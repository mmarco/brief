/**
 * Outlook compose writes through the account's signed-in Outlook web app (add-browser-session-sources D1, D6, D15).
 *
 * - Draft create, native reply, reply-all and forward, update, attachments and discard call the web app's own service
 *   actions from inside the page (`app.ts`). Each saved draft is read back from Drafts. A discarded draft moves to
 *   Deleted Items, where the user can recover it, and must no longer be in Drafts.
 * - A send reads the draft back from Outlook just before it sends and compares its recipients with the attempt
 *   (`runWriteStep`). A mismatch, an extra recipient, a draft with no recipient, a lost session or a changed page stops
 *   before the send (`OutlookWriteNotStartedError`). The send is 1 `UpdateItem` call with `SendAndSaveCopy`, never
 *   repeated. Sent Items confirms it. No confirmation in time is an unknown outcome, and nothing is sent again.
 * - Every request is checked against `OUTLOOK_WRITE_ACTIONS` before it starts, and every change is checked to act on
 *   one of the user's own drafts only (email-compose "Outlook writing is separate from acquisition").
 *
 * Seen on a real account (2026-12-06, `docs/validation/browser-session-mail-writes.md`): `CreateItem`, `UpdateItem`,
 * `CreateAttachment` and `DeleteItem` save, change and discard a draft, and the `UpdateItem` send sends it. `SendItem`
 * answers 500 and sends nothing. A `ReplyToItem` without the original's change key answered an error class; the real
 * app's own reply sends the change key and the fields on the response object, and the writer does the same. Forward
 * and `DeleteAttachment` are not proven on a real account.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { Page } from '../../../shared/node/browser-session/attach';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer, PACING } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseShape } from '../../../shared/node/browser-session/shape';
import { runWriteStep, toProviderOutcome } from '../../../shared/node/browser-session/writeStep';
import type { VerifiedComposeFile } from '../../../shared/node/emailComposeProvider';
import { OutlookGraphError, type GraphMessage } from '../types';
import {
  OutlookCreatedDraftError,
  OutlookWriteNotStartedError,
  type GraphAttachment,
  type OutlookDraftFields,
  type OutlookDraftWriter,
} from '../types';
import { createOwaAppSession, OWA_REQUEST_HEADER, OWA_SERVICE_PATH } from './app';
import { MESSAGE_SHAPE, owaToGraphMessage, toEwsId, toRestId } from './client';
import { owaConversationItemsShape, owaFindFolderShape, owaGetItemShape, type OwaMessage } from './shapes';

/** The service actions that the Outlook compose path may call: draft operations, the send and the reads they need. */
export const OUTLOOK_WRITE_ACTIONS: readonly string[] = Object.freeze([
  'FindFolder',
  'GetItem',
  'GetConversationItems',
  'CreateItem',
  'UpdateItem',
  'CreateAttachment',
  'DeleteAttachment',
  'DeleteItem',
]);

/** True when `method` and `pathWithQuery` are a request that the Outlook compose path may make. */
export function isOutlookWriteCall(method: string, pathWithQuery: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://outlook.invalid');
  } catch {
    return false;
  }
  const names = [...url.searchParams.keys()];
  if (method.toUpperCase() === 'GET' && url.pathname === '/mail/') return names.every((n) => n === 'login_hint');
  if (method.toUpperCase() !== 'POST' || url.pathname !== OWA_SERVICE_PATH) return false;
  const action = url.searchParams.get('action');
  return action !== null && OUTLOOK_WRITE_ACTIONS.includes(action) && names.every((n) => n === 'action' || n === 'app');
}

/** Throws before any request that is not one of `OUTLOOK_WRITE_ACTIONS`. */
export function assertOutlookWriteCall(method: string, pathWithQuery: string): void {
  if (!isOutlookWriteCall(method, pathWithQuery)) throw new Error('outlook-call-not-allowed');
}

export interface OutlookBrowserWriterOptions {
  origins: ProviderOriginSet;
  clock: Clock;
  /** How long Sent Items may take to show a send. */
  confirmTimeoutMs: number;
  /** The account's address: the writer opens that account's mailbox. */
  account: string;
  /** The account's browser state when a send starts. Default `connected`: main checks it before it gives the page. */
  sessionState?: () => BrowserAccountState;
  signal?: AbortSignal;
  /** How long to wait for the web app's first service call. Default 30 s. */
  observeTimeoutMs?: number;
}

const MAX_COMPOSE_BYTES = 25 * 1024 * 1024;
/** The wait between 2 write requests of one account; each throttle answer doubles it. */
const WRITE_DELAY_MS = 250;

const writeAnswerShape = z.object({
  Body: z.object({
    ResponseMessages: z.object({
      Items: z
        .array(
          z.union([
            z.object({
              ResponseClass: z.literal('Success'),
              ResponseCode: z.literal('NoError'),
              Items: z
                .array(z.object({ ItemId: z.object({ Id: z.string().min(1).max(1024) }) }))
                .max(1)
                // A send (`SendAndSaveCopy`) answers `Items: null` (2026-12-06).
                .nullable()
                .optional(),
            }),
            z.object({ ResponseClass: z.enum(['Error', 'Warning']), ResponseCode: z.string().max(128) }),
          ]),
        )
        .length(1),
    }),
  }),
});

const request = (type: string, body: Record<string, unknown>) => ({
  __type: `${type}JsonRequest:#Exchange`,
  Header: OWA_REQUEST_HEADER,
  Body: { __type: `${type}Request:#Exchange`, ...body },
});
const wire = (addresses: readonly string[]) => addresses.map((address) => ({ EmailAddress: address }));
const addresses = (list: GraphMessage['toRecipients']): string[] =>
  list.map((r) => r.emailAddress?.address ?? '').filter((a) => a !== '');
const lower = (list: readonly string[]): string[] => list.map((a) => a.trim().toLowerCase()).sort();
const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  JSON.stringify(lower(a)) === JSON.stringify(lower(b));

/**
 * The text of an HTML body, for comparison: Exchange stores a saved body inside its own document, head and style, so
 * the stored HTML is never the HTML that Brief sent. The text is the same.
 */
export function textOf(html: string): string {
  return html
    .replace(/<(head|style|script)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/** The code of a failure before Outlook changed anything, or null. */
function notStartedCode(error: unknown): string | null {
  if (error instanceof OutlookWriteNotStartedError) return error.code;
  if (error instanceof BrowserSignInNeededError) return 'reconnect-needed';
  if (error instanceof BrowserNeedsUpdateError) return 'browser-needs-update';
  if (error instanceof OutlookGraphError && error.code === 'outlook-mail-rate-limited') return 'rate-limited';
  return null;
}

/** Runs `run`; a failure before anything changed at Outlook becomes `OutlookWriteNotStartedError`. */
async function beforeChange<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    // A draft that is gone or is not a draft is the caller's conflict, as on the Graph path.
    if (error instanceof OutlookGraphError && error.code === 'outlook-mail-not-draft') throw error;
    const code = notStartedCode(error);
    throw code ? new OutlookWriteNotStartedError(code) : error;
  }
}

export function createOutlookBrowserWriter(page: Page, o: OutlookBrowserWriterOptions): OutlookDraftWriter {
  const signal = o.signal ?? new AbortController().signal;
  const app = createOwaAppSession(page, {
    origins: o.origins,
    pacer: createPacer({ delayMs: WRITE_DELAY_MS, maxBackoffMs: PACING.microsoft.maxBackoffMs, clock: o.clock }),
    signal,
    account: o.account,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    // A change is never repeated after a failure that may have applied it.
    maxAttempts: 1,
    assertCall: assertOutlookWriteCall,
  });
  const origin = o.origins.app.mail ?? '';

  async function call(action: string, body: Record<string, unknown>): Promise<unknown> {
    const response = await app.service(action, request(action, body));
    if (response.status === 440 || response.status === 403) throw new BrowserSignInNeededError();
    if (response.status === 400 || response.status === 404) throw new BrowserNeedsUpdateError(`outlook.${action}`);
    if (response.status !== 200) throw new OutlookGraphError('outlook-mail-unavailable', response.status, null);
    return response.json;
  }

  /** The one answer item of a change: the new item id, if it gave one. Error codes map as on the Graph path. */
  async function change(action: string, body: Record<string, unknown>): Promise<string | null> {
    const answer = parseShape(writeAnswerShape, await call(action, body), `outlook.${action}`);
    const item = answer.Body.ResponseMessages.Items[0]!;
    if (item.ResponseClass === 'Success') {
      const id = 'Items' in item ? item.Items?.[0]?.ItemId.Id : undefined;
      return id ? toRestId(id) : null;
    }
    if (item.ResponseCode === 'ErrorIrresolvableConflict')
      throw new OutlookGraphError('outlook-mail-conflict', 409, null);
    if (item.ResponseCode === 'ErrorItemNotFound') throw new OutlookGraphError('outlook-mail-not-draft', 404, null);
    throw new OutlookGraphError('outlook-mail-request-refused', 200, null);
  }

  let folderIds: Promise<{ drafts: string; sent: string }> | null = null;
  /** The ids of Drafts and Sent Items, read once. */
  function folders(): Promise<{ drafts: string; sent: string }> {
    folderIds ??= (async () => {
      const answer = parseShape(
        owaFindFolderShape,
        await call('FindFolder', {
          // The real app's `Default` shape has no well-known name (2026-12-06): ask for it.
          FolderShape: {
            __type: 'FolderResponseShape:#Exchange',
            BaseShape: 'Default',
            AdditionalProperties: [{ __type: 'PropertyUri:#Exchange', FieldURI: 'DistinguishedFolderId' }],
          },
          ParentFolderIds: [{ __type: 'DistinguishedFolderId:#Exchange', Id: 'msgfolderroot' }],
          Traversal: 'Deep',
          // The real app answers 400 to a deep walk without paging (2026-12-06).
          Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 500 },
        }),
        'outlook.FindFolder',
      );
      const item = answer.Body.ResponseMessages.Items[0];
      if (!item || item.ResponseClass !== 'Success' || !('RootFolder' in item))
        throw new BrowserNeedsUpdateError('outlook.FindFolder');
      const role = (name: string) =>
        item.RootFolder.Folders.find((f) => f.DistinguishedFolderId === name)?.FolderId.Id ?? null;
      const drafts = role('drafts');
      const sent = role('sentitems');
      if (!drafts || !sent) throw new BrowserNeedsUpdateError('outlook.FindFolder');
      return { drafts: toRestId(drafts), sent: toRestId(sent) };
    })().catch((error: unknown) => {
      folderIds = null;
      throw error;
    });
    return folderIds;
  }

  /** The item as Outlook holds it now, or null on `ErrorItemNotFound`. */
  async function item(id: string): Promise<{ message: GraphMessage; owa: OwaMessage } | null> {
    if (!id || id.length > 1024) throw new OutlookGraphError('outlook-mail-request-refused', null, null);
    const answer = parseShape(
      owaGetItemShape,
      await call('GetItem', {
        // The real app gives `Attachments` only when asked for (2026-12-06).
        ItemShape: MESSAGE_SHAPE,
        ItemIds: [{ __type: 'ItemId:#Exchange', Id: toEwsId(id) }],
      }),
      'outlook.GetItem',
    );
    const found = answer.Body.ResponseMessages.Items[0];
    if (!found) throw new BrowserNeedsUpdateError('outlook.GetItem');
    if (found.ResponseClass !== 'Success' || !('Items' in found)) {
      if (found.ResponseCode === 'ErrorItemNotFound') return null;
      throw new OutlookGraphError('outlook-mail-unavailable', 200, null);
    }
    const owa = found.Items[0]!;
    const { message } = owaToGraphMessage(owa, origin);
    if (message.id !== id) throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
    return { message, owa };
  }

  /** The user's own draft in Drafts. Anything else is refused before Brief acts on it. */
  async function draft(id: string): Promise<{ message: GraphMessage; owa: OwaMessage }> {
    const held = await item(id);
    const { drafts } = await folders();
    if (!held || !held.message.isDraft || held.message.parentFolderId !== drafts)
      throw new OutlookGraphError('outlook-mail-not-draft', null, null);
    return held;
  }

  const fileAttachments = (owa: OwaMessage): GraphAttachment[] =>
    (owa.Attachments ?? []).map((a) => ({
      id: toRestId(a.AttachmentId.Id),
      name: a.Name ?? 'Attachment',
      size: a.Size ?? 0,
      contentType: a.ContentType ?? 'application/octet-stream',
    }));

  /** The fields as Drafts shows them must be the fields that Brief saved. */
  function confirmFields(message: GraphMessage, fields: OutlookDraftFields): void {
    if (
      !sameList(addresses(message.toRecipients), fields.to) ||
      !sameList(addresses(message.ccRecipients), fields.cc) ||
      !sameList(addresses(message.bccRecipients), fields.bcc) ||
      (message.subject ?? '') !== fields.subject ||
      textOf(message.body.content) !== textOf(fields.html)
    )
      throw new OutlookGraphError('outlook-mail-draft-not-confirmed', 200, null);
  }

  async function update(id: string, fields: OutlookDraftFields): Promise<GraphMessage> {
    const current = await beforeChange(() => draft(id));
    const set = (field: string, value: Record<string, unknown>) => ({
      __type: 'SetItemField:#Exchange',
      Path: { __type: 'PropertyUri:#Exchange', FieldURI: field },
      Item: { __type: 'Message:#Exchange', ...value },
    });
    await beforeMutation(() =>
      change('UpdateItem', {
        ItemChanges: [
          {
            __type: 'ItemChange:#Exchange',
            ItemId: { __type: 'ItemId:#Exchange', Id: toEwsId(id), ChangeKey: current.message.changeKey },
            Updates: [
              set('ToRecipients', { ToRecipients: wire(fields.to) }),
              set('CcRecipients', { CcRecipients: wire(fields.cc) }),
              set('BccRecipients', { BccRecipients: wire(fields.bcc) }),
              set('Subject', { Subject: fields.subject }),
              set('Body', { Body: { __type: 'BodyContentType:#Exchange', BodyType: 'HTML', Value: fields.html } }),
            ],
          },
        ],
        ConflictResolution: 'NeverOverwrite',
        MessageDisposition: 'SaveOnly',
      }),
    );
    // Confirmed from Drafts.
    const saved = await draft(id);
    confirmFields(saved.message, fields);
    return saved.message;
  }

  /**
   * One change. An authentication refusal or a throttle answer applied nothing; any other failure after the request
   * started is the caller's unknown outcome.
   */
  async function beforeMutation<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof BrowserSignInNeededError) throw new OutlookWriteNotStartedError('reconnect-needed');
      if (error instanceof OutlookGraphError && error.code === 'outlook-mail-rate-limited')
        throw new OutlookWriteNotStartedError('rate-limited');
      throw error;
    }
  }

  return {
    async verifyAccount() {
      await beforeChange(() => app.open());
      const address = app.address();
      return { id: address, userPrincipalName: address, mail: address, proxyAddresses: [] };
    },
    async message(id) {
      return (await beforeChange(() => item(id)))?.message ?? null;
    },
    async attachments(id) {
      const held = await beforeChange(() => draft(id));
      return fileAttachments(held.owa);
    },
    async create(fields, parent) {
      const parentKey = await beforeChange(async () => {
        await folders();
        if (!parent) return null;
        const held = await item(parent.id);
        if (!held || held.message.isDraft) throw new OutlookWriteNotStartedError('outlook-mail-invalid-parent');
        return held.message.changeKey ?? null;
      });
      const body = { __type: 'BodyContentType:#Exchange', BodyType: 'HTML', Value: fields.html };
      const recipients = {
        ToRecipients: wire(fields.to),
        CcRecipients: wire(fields.cc),
        BccRecipients: wire(fields.bcc),
        Subject: fields.subject,
      };
      const created = await beforeMutation(() =>
        change(
          'CreateItem',
          parent
            ? {
                // As the real app makes a reply (2026-12-06): the original's id WITH its change key, Brief's fields
                // on the response object, and no target folder (Drafts). Without the change key Exchange refuses it.
                MessageDisposition: 'SaveOnly',
                Items: [
                  {
                    __type: `${parent.kind === 'reply' ? 'ReplyToItem' : parent.kind === 'reply-all' ? 'ReplyAllToItem' : 'ForwardItem'}:#Exchange`,
                    ReferenceItemId: {
                      __type: 'ItemId:#Exchange',
                      Id: toEwsId(parent.id),
                      ...(parentKey ? { ChangeKey: parentKey } : {}),
                    },
                    NewBodyContent: { BodyType: 'HTML', Value: fields.html },
                    ...recipients,
                  },
                ],
              }
            : {
                MessageDisposition: 'SaveOnly',
                SavedItemFolderId: {
                  __type: 'TargetFolderId:#Exchange',
                  BaseFolderId: { __type: 'DistinguishedFolderId:#Exchange', Id: 'drafts' },
                },
                Items: [{ __type: 'Message:#Exchange', ...recipients, Body: body }],
              },
        ),
      );
      if (!created) throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      try {
        // A native reply or forward is bound to its thread; its fields then become exactly Brief's.
        if (parent) return await update(created, fields);
        const saved = await draft(created);
        confirmFields(saved.message, fields);
        return saved.message;
      } catch (error) {
        throw new OutlookCreatedDraftError(created, error);
      }
    },
    update,
    async addFile(id, file: VerifiedComposeFile) {
      await beforeChange(() => draft(id));
      if (file.size < 0 || file.size > MAX_COMPOSE_BYTES || !Number.isSafeInteger(file.size))
        throw new OutlookWriteNotStartedError('outlook-mail-file-too-large');
      const bytes = await readFile(file.path);
      if (bytes.length !== file.size || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
        throw new OutlookWriteNotStartedError('outlook-mail-file-changed');
      await beforeMutation(() =>
        change('CreateAttachment', {
          ParentItemId: { __type: 'ItemId:#Exchange', Id: toEwsId(id) },
          Attachments: [
            {
              __type: 'FileAttachment:#Exchange',
              Name: file.name,
              ContentType: file.mimeType,
              Content: bytes.toString('base64'),
            },
          ],
        }),
      );
      // Confirmed from Drafts: the draft carries the file.
      const held = await draft(id);
      // Exchange gives the size of the stored attachment, which is larger than the file's bytes.
      if (!fileAttachments(held.owa).some((a) => a.name === file.name && a.size >= file.size))
        throw new OutlookGraphError('outlook-mail-draft-not-confirmed', 200, null);
    },
    async removeAttachment(id, attachmentId) {
      const held = await beforeChange(() => draft(id));
      if (!fileAttachments(held.owa).some((a) => a.id === attachmentId))
        throw new OutlookGraphError('outlook-mail-not-draft', null, null);
      await beforeMutation(() =>
        change('DeleteAttachment', {
          AttachmentIds: [{ __type: 'AttachmentId:#Exchange', Id: toEwsId(attachmentId) }],
        }),
      );
      const after = await draft(id);
      if (fileAttachments(after.owa).some((a) => a.id === attachmentId))
        throw new OutlookGraphError('outlook-mail-draft-not-confirmed', 200, null);
    },
    async discard(id) {
      await beforeChange(() => draft(id));
      // Moved to Deleted Items, where the user can recover it; never a permanent delete.
      await beforeMutation(() =>
        change('DeleteItem', {
          ItemIds: [{ __type: 'ItemId:#Exchange', Id: toEwsId(id) }],
          DeleteType: 'MoveToDeletedItems',
        }),
      );
      // Confirmed from Drafts: the draft is no longer there.
      const after = await item(id);
      const { drafts } = await folders();
      if (after && after.message.isDraft && after.message.parentFolderId === drafts)
        throw new OutlookGraphError('outlook-mail-draft-not-confirmed', 200, null);
    },
    async send(id, expected) {
      const first = await beforeChange(() => draft(id));
      const want = expected ?? {
        to: addresses(first.message.toRecipients),
        cc: addresses(first.message.ccRecipients),
        bcc: addresses(first.message.bccRecipients),
      };
      const { sent } = await beforeChange(() => folders());
      let current = first.message;
      let sentId: string | null = null;
      const outcome = await runWriteStep(
        {
          sessionState: o.sessionState ?? (() => 'connected'),
          expected: { kind: 'recipients', to: [...want.to], cc: [...want.cc], bcc: [...want.bcc] },
          // The draft as Outlook holds it just before the send.
          readBack: async () => {
            const held = await draft(id);
            current = held.message;
            if (
              expected?.stillMatchesDraft &&
              (!current.changeKey || !expected.stillMatchesDraft(current, fileAttachments(held.owa)))
            )
              throw new OutlookGraphError('outlook-mail-conflict', 409, null);
            const to = addresses(current.toRecipients);
            const cc = addresses(current.ccRecipients);
            const bcc = addresses(current.bccRecipients);
            return {
              target: { kind: 'recipients', to, cc, bcc },
              sendEnabled: current.isDraft && to.length + cc.length + bcc.length > 0,
              uncommitted: [],
            };
          },
          // 1 send of exactly the revision that was read back. The real app refuses `SendItem` with 500
          // (2026-12-06); it sends a saved draft with `UpdateItem` and `SendAndSaveCopy`. The change key and
          // `NeverOverwrite` refuse a draft that changed after the read-back. The update keeps the read subject.
          dispatch: async () => {
            await change('UpdateItem', {
              ItemChanges: [
                {
                  __type: 'ItemChange:#Exchange',
                  ItemId: { __type: 'ItemId:#Exchange', Id: toEwsId(id), ChangeKey: current.changeKey },
                  Updates: [
                    {
                      __type: 'SetItemField:#Exchange',
                      Path: { __type: 'PropertyUri:#Exchange', FieldURI: 'Subject' },
                      Item: { __type: 'Message:#Exchange', Subject: current.subject ?? '' },
                    },
                  ],
                },
              ],
              ConflictResolution: 'NeverOverwrite',
              MessageDisposition: 'SendAndSaveCopy',
              SavedItemFolderId: {
                __type: 'TargetFolderId:#Exchange',
                BaseFolderId: { __type: 'DistinguishedFolderId:#Exchange', Id: 'sentitems' },
              },
              SendCalendarInvitationsOrCancellations: 'SendToNone',
            });
          },
          // Sent Items shows the message with the draft's Internet message id.
          confirm: async () => {
            if (!current.conversationId || !current.internetMessageId) return false;
            const answer = parseShape(
              owaConversationItemsShape,
              await call('GetConversationItems', {
                Conversations: [
                  {
                    __type: 'ConversationRequestType:#Exchange',
                    ConversationId: { __type: 'ItemId:#Exchange', Id: toEwsId(current.conversationId) },
                  },
                ],
                ItemShape: MESSAGE_SHAPE,
                // The real app refuses more than 100 items (2026-12-06). Newest first: the sent message is new.
                SortOrder: 'DateOrderDescending',
                MaxItemsToReturn: 100,
              }),
              'outlook.GetConversationItems',
            );
            for (const entry of answer.Body.ResponseMessages.Items)
              if (entry.ResponseClass === 'Success' && 'Conversation' in entry)
                for (const node of entry.Conversation.ConversationNodes)
                  for (const m of node.Items) {
                    const mapped = owaToGraphMessage(m, origin).message;
                    if (
                      !mapped.isDraft &&
                      mapped.parentFolderId === sent &&
                      mapped.internetMessageId === current.internetMessageId
                    )
                      sentId = mapped.id;
                  }
            return sentId !== null;
          },
        },
        { confirmTimeoutMs: o.confirmTimeoutMs, clock: o.clock, signal },
      );
      if (outcome.kind === 'not-sent') {
        const result = toProviderOutcome(outcome);
        throw new OutlookWriteNotStartedError(result.kind === 'not-sent' ? result.code : 'browser-not-sent');
      }
      if (outcome.kind === 'unknown' || sentId === null)
        throw new OutlookGraphError('outlook-mail-send-unconfirmed', null, null);
      return { sentMessageId: sentId };
    },
  };
}
