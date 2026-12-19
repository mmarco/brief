/**
 * Outlook Mail acquisition through the account's signed-in Outlook web app (add-browser-session-sources D5, D5a, D7,
 * D8, D14). The client loads the web app for the account, observes the app's own service call, and calls the app's
 * read actions from inside the page with the page's own headers (`app.ts`). It maps every answer into the Graph-shaped
 * values of the acquisition seam (`OutlookMailSourceClient`), so `OutlookMailPayload`, the mapper and the repositories
 * do not change.
 *
 * Read only: every request is checked against `OUTLOOK_READ_CALLS` before it starts. The client has no write action,
 * so an import cannot send, move, delete, flag, categorize or mark a message read (source-sync "Outlook Mail
 * acquisition is read-only"). A signed-out page or an authentication refusal throws `BrowserSignInNeededError`; an
 * answer of another form throws `BrowserNeedsUpdateError`. Only `ErrorItemNotFound` for an asked item is Microsoft's
 * proof that a message no longer exists (D137).
 *
 * Ids: the web app uses Exchange ids, Graph and Brief's records use REST ids. The two forms differ only in 2
 * characters (`/` and `+` against `-` and `_`), so held records keep their ids (D9 step 3). Task 15.x confirms this on
 * a real account.
 */
import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { z } from 'zod';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import type { InPageResponse } from '../../../shared/node/browser-session/observe';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import { requireSource, SourceContractError } from '../../../source/contract';
import { SourceItemError } from '../../../source/itemErrors';
import { OUTLOOK_FOLDER_ROLES, type OutlookFolderRole } from '../../../source/payloads/outlook-mail';
import {
  OutlookGraphError,
  type GraphAttachmentMeta,
  type GraphFolder,
  type GraphMessage,
  type GraphRecipient,
} from '../types';
import {
  OWA_FOLDER_BATCH,
  type OutlookMailSourceClient,
  type OwaConversationItem,
  type OwaConversationPage,
  type OwaConversationRead,
} from '../source-client';
import { createOwaAppSession, OWA_REQUEST_HEADER, OWA_SERVICE_PATH } from './app';
import { outlookItemPreview } from './itemPreview';
import {
  owaConversationAnswerShape,
  owaConversationEntryShape,
  owaErrorItemShape,
  owaFindConversationFrame,
  owaFindFolderShape,
  owaGetAttachmentShape,
  owaGetItemSuccessShape,
  owaMessageShape,
  owaResponseItemsFrame,
  type OwaMessage,
} from './shapes';

/** The service actions that Outlook Mail acquisition may call. None of them changes state at Microsoft. */
export const OUTLOOK_READ_ACTIONS: readonly string[] = Object.freeze([
  'FindFolder',
  'FindConversation',
  'GetConversationItems',
  'GetItem',
  'GetAttachment',
  // The Internet Message-ID search that finds a moved message (review 14.1, finding 4).
  'FindItem',
]);

/** One kind of request that Outlook Mail acquisition may make. Nothing else is reachable. */
export const OUTLOOK_READ_CALLS = Object.freeze([
  { name: 'outlook.app', method: 'GET', path: '/mail/', query: ['login_hint'] },
  { name: 'outlook.service', method: 'POST', path: OWA_SERVICE_PATH, actions: OUTLOOK_READ_ACTIONS },
] as const);

/** True when `method` and `pathWithQuery` are one of `OUTLOOK_READ_CALLS`. */
export function isOutlookReadCall(method: string, pathWithQuery: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://outlook.invalid');
  } catch {
    return false;
  }
  const verb = method.toUpperCase();
  const names = [...url.searchParams.keys()];
  if (verb === 'GET' && url.pathname === '/mail/') return names.every((name) => name === 'login_hint');
  if (verb === 'POST' && url.pathname === OWA_SERVICE_PATH) {
    const action = url.searchParams.get('action');
    return (
      action !== null &&
      OUTLOOK_READ_ACTIONS.includes(action) &&
      names.every((name) => name === 'action' || name === 'app')
    );
  }
  return false;
}

/** Throws before any request that is not one of `OUTLOOK_READ_CALLS`. */
export function assertOutlookReadCall(method: string, pathWithQuery: string): void {
  if (!isOutlookReadCall(method, pathWithQuery)) throw new Error('outlook-call-not-allowed');
}

/** The Exchange form of a REST id, as the Outlook web app takes it. */
export const toEwsId = (rest: string): string => rest.replace(/-/g, '/').replace(/_/g, '+');
/** The REST form of an Exchange id, as Graph and Brief's records use it. */
export const toRestId = (ews: string): string => ews.replace(/\//g, '-').replace(/\+/g, '_');

export interface OutlookBrowserClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The client opens that account's mailbox. */
  account: string;
  /** How long to wait for the web app's first service call. Default 30 s. */
  observeTimeoutMs?: number;
  /** Called before each request starts. It throws to end the run before the request. */
  beforeRequest?: () => void;
  /** Attempts of one call after a throttle or a server failure. Default 4. */
  maxAttempts?: number;
}

/** Conversations of one folder page. */
const CONVERSATION_PAGE = 25;
/** Conversations of one `GetConversationItems` call. */
const CONVERSATION_BATCH = 10;
/** The most items that 1 `GetConversationItems` call may ask for. More answers `ErrorInvalidOperation` (2026-12-06). */
const CONVERSATION_ITEMS_MAX = 100;
const MAX_FOLDERS = 2000;
/** The folder fields that the `Default` shape leaves out (real app, 2026-12-06). */
const FOLDER_PROPERTIES = ['ParentFolderId', 'FolderClass', 'DistinguishedFolderId'] as const;
/** A mail folder: class `IPF.Note` or a subclass of it. Calendar, contacts, tasks and other folders are not mail. */
export const isMailFolderClass = (folderClass: string | null | undefined): boolean =>
  folderClass === 'IPF.Note' || (folderClass?.startsWith('IPF.Note.') ?? false);

const ATTACHMENT_TYPES: Readonly<Record<string, string>> = {
  'FileAttachment:#Exchange': '#microsoft.graph.fileAttachment',
  'ItemAttachment:#Exchange': '#microsoft.graph.itemAttachment',
  'ReferenceAttachment:#Exchange': '#microsoft.graph.referenceAttachment',
};
const FLAGS = { NotFlagged: 'notFlagged', Flagged: 'flagged', Complete: 'complete' } as const;

/**
 * The message shape of `GetConversationItems` and `GetItem`. On the real app (2026-12-06) `AllProperties` gives the
 * full `Body`, but no `Preview`, `InternetMessageHeaders` or `Attachments` unless asked for.
 */
export const MESSAGE_SHAPE = {
  __type: 'ItemResponseShape:#Exchange',
  BaseShape: 'AllProperties',
  BodyType: 'HTML',
  AdditionalProperties: [
    { __type: 'PropertyUri:#Exchange', FieldURI: 'InternetMessageHeaders' },
    { __type: 'PropertyUri:#Exchange', FieldURI: 'Attachments' },
    { __type: 'PropertyUri:#Exchange', FieldURI: 'Preview' },
  ],
};

const owaItemFolderItem = z.union([
  z.object({
    ResponseClass: z.literal('Success'),
    ResponseCode: z.literal('NoError'),
    Items: z
      .array(
        z.object({
          ItemId: z.object({ Id: z.string().min(1).max(1024) }).optional(),
          IsRead: z.unknown().optional(),
          ParentFolderId: z.object({ Id: z.string().min(1).max(1024) }),
        }),
      )
      .length(1),
  }),
  z.object({ ResponseClass: z.enum(['Error', 'Warning']), ResponseCode: z.string().max(128) }),
]);
/** The success item of a `GetItem` answer that asked for the folder of 1 message. */
const owaItemFolderSuccess = z.object({
  ResponseClass: z.literal('Success'),
  ResponseCode: z.literal('NoError'),
  Items: z.array(z.object({ ParentFolderId: z.object({ Id: z.string().min(1).max(1024) }) })).length(1),
});
/** A `GetItem` answer for several ids: 1 answer item for each asked id, in the same order. */
const owaItemFoldersShape = z.object({
  Body: z.object({ ResponseMessages: z.object({ Items: z.array(owaItemFolderItem).max(OWA_FOLDER_BATCH) }) }),
});

const recipient = (
  m: { Name?: string | null | undefined; EmailAddress?: string | null | undefined } | null | undefined,
): GraphRecipient =>
  m?.EmailAddress
    ? { emailAddress: { address: m.EmailAddress, ...(m.Name ? { name: m.Name } : {}) } }
    : { emailAddress: {} };

function attachmentMeta(a: NonNullable<OwaMessage['Attachments']>[number]): GraphAttachmentMeta {
  return {
    id: toRestId(a.AttachmentId.Id),
    '@odata.type': ATTACHMENT_TYPES[a.__type] ?? '#unknown',
    name: a.Name ?? null,
    contentType: a.ContentType ?? null,
    size: a.Size ?? null,
    isInline: a.IsInline ?? false,
    contentId: a.ContentId ?? null,
    ...(a.AttachLongPathName ? { sourceUrl: a.AttachLongPathName } : {}),
  };
}

/** One web app message as the Graph message the mapper reads. */
export function owaToGraphMessage(m: OwaMessage, origin: string): OwaConversationItem {
  const attachments = (m.Attachments ?? []).map(attachmentMeta);
  const message: GraphMessage = {
    id: toRestId(m.ItemId.Id),
    changeKey: m.ItemId.ChangeKey ?? null,
    conversationId: m.ConversationId ? toRestId(m.ConversationId.Id) : null,
    internetMessageId: m.InternetMessageId ?? null,
    parentFolderId: toRestId(m.ParentFolderId.Id),
    subject: m.Subject ?? null,
    bodyPreview: m.Preview ?? '',
    bodyEvidence: !m.Body ? 'missing' : m.Body.IsTruncated ? 'truncated' : 'full',
    body: { contentType: m.Body?.BodyType === 'Text' ? 'text' : 'html', content: m.Body?.Value ?? '' },
    receivedDateTime: m.DateTimeReceived ?? null,
    sentDateTime: m.DateTimeSent ?? null,
    isRead: m.IsRead,
    isDraft: m.IsDraft ?? false,
    flag: { flagStatus: FLAGS[m.Flag?.FlagStatus ?? 'NotFlagged'] },
    categories: m.Categories ?? [],
    // The web app's own read link; the mapper keeps it only when it is https.
    webLink: `${origin}/owa/?ItemID=${encodeURIComponent(m.ItemId.Id)}&exvsurl=1&viewmodel=ReadMessageItem`,
    from: m.From ? recipient(m.From.Mailbox) : null,
    sender: m.Sender ? recipient(m.Sender.Mailbox) : null,
    toRecipients: (m.ToRecipients ?? []).map(recipient),
    ccRecipients: (m.CcRecipients ?? []).map(recipient),
    bccRecipients: (m.BccRecipients ?? []).map(recipient),
    replyTo: (m.ReplyTo ?? []).map(recipient),
    internetMessageHeaders: (m.InternetMessageHeaders ?? []).map((h) => ({ name: h.HeaderName, value: h.Value })),
    hasAttachments: (m.HasAttachments ?? false) || attachments.length > 0,
  };
  return { message, attachments };
}

/** The Exchange id of a raw message or conversation entry, read without its other fields, or null. */
function entryKeyOf(raw: unknown, field: 'ItemId' | 'ConversationId'): string | null {
  const id = (raw as Record<string, { Id?: unknown } | undefined> | null)?.[field]?.Id;
  return typeof id === 'string' && id.length > 0 && id.length <= 1024 ? id : null;
}
const messageKeyOf = (raw: unknown): string | null => entryKeyOf(raw, 'ItemId');

/** Logs that Outlook refused 1 part of the mailbox. Outlook's own code is a fixed word; any other text is not logged. */
function logRefusal(part: 'conversation' | 'message' | 'folder', code: string): void {
  console.warn(`[outlook-mail] Outlook refused 1 ${part}:`, /^[A-Za-z]{1,64}$/.test(code) ? code : 'unknown-code');
}

const request = (type: string, body: Record<string, unknown>) => ({
  __type: `${type}JsonRequest:#Exchange`,
  Header: OWA_REQUEST_HEADER,
  Body: { __type: `${type}Request:#Exchange`, ...body },
});

export function createOutlookBrowserClient(page: Page, o: OutlookBrowserClientOptions): OutlookMailSourceClient {
  const app = createOwaAppSession(page, {
    origins: o.origins,
    pacer: o.pacer,
    signal: o.signal,
    account: o.account,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    ...(o.maxAttempts ? { maxAttempts: o.maxAttempts } : {}),
    assertCall: assertOutlookReadCall,
  });
  const origin = o.origins.app.mail ?? '';
  let attachmentDiagnostics = 0;
  const attachmentDiagnostic = (fact: string): void => {
    if (attachmentDiagnostics++ < 80) console.warn(`[outlook-mail-attachment] ${fact}`);
  };

  /** The JSON answer of one read action. A refusal of the session or of the request is never data. */
  async function call(action: string, body: Record<string, unknown>): Promise<unknown> {
    const response: InPageResponse = await app.service(action, request(action, body));
    if (action === 'GetAttachment' && response.status !== 200)
      attachmentDiagnostic(
        `stage=response status=${response.status} category=${response.status === 403 || response.status === 440 ? 'identity' : response.status === 400 || response.status === 404 ? 'rejected' : 'other'}`,
      );
    // Outlook's own answer to an expired session (440) or a refused one.
    if (response.status === 440 || response.status === 403) throw new BrowserSignInNeededError();
    if (response.status === 400 || response.status === 404) {
      if (action === 'GetAttachment') throw new SourceContractError('outlook-mail-attachment-http-rejected');
      throw new BrowserNeedsUpdateError(`outlook.${action}`);
    }
    if (response.status !== 200) throw new OutlookGraphError('outlook-mail-invalid-response', response.status, null);
    return response.json;
  }

  /**
   * Every mail folder below the mailbox root, page by page. The real app's `Default` folder shape has no parent, no
   * class and no well-known name (seen 2026-12-06), so the request asks for them. The root also holds calendar,
   * contacts, tasks and other folders; only mail folders (`IPF.Note` and its subclasses) are kept, as Graph's
   * `mailFolders` lists them.
   */
  async function readFolders(): Promise<Array<GraphFolder & { role: string | null }>> {
    const all: Array<GraphFolder & { role: string | null }> = [];
    let listed = 0;
    for (let offset = 0; listed < MAX_FOLDERS;) {
      const answer = parseShape(
        owaFindFolderShape,
        await call('FindFolder', {
          FolderShape: {
            __type: 'FolderResponseShape:#Exchange',
            BaseShape: 'Default',
            AdditionalProperties: FOLDER_PROPERTIES.map((FieldURI) => ({ __type: 'PropertyUri:#Exchange', FieldURI })),
          },
          ParentFolderIds: [{ __type: 'DistinguishedFolderId:#Exchange', Id: 'msgfolderroot' }],
          Traversal: 'Deep',
          Paging: {
            __type: 'IndexedPageView:#Exchange',
            BasePoint: 'Beginning',
            Offset: offset,
            MaxEntriesReturned: 500,
          },
        }),
        'outlook.FindFolder',
      );
      const item = answer.Body.ResponseMessages.Items[0];
      if (!item || item.ResponseClass !== 'Success' || !('RootFolder' in item))
        throw new BrowserNeedsUpdateError('outlook.FindFolder');
      for (const f of item.RootFolder.Folders) {
        listed += 1;
        if (!isMailFolderClass(f.FolderClass)) continue;
        all.push({
          id: toRestId(f.FolderId.Id),
          parentFolderId: f.ParentFolderId ? toRestId(f.ParentFolderId.Id) : null,
          displayName: f.DisplayName ?? '',
          role: f.DistinguishedFolderId ?? null,
        });
      }
      if (item.RootFolder.IncludesLastItemInRange || item.RootFolder.Folders.length === 0) break;
      offset += item.RootFolder.Folders.length;
    }
    return all;
  }
  /** The tree read asks for the folders and the well-known ids together: one `FindFolder` walk answers both. */
  let cached: { promise: Promise<Array<GraphFolder & { role: string | null }>>; used: Set<string> } | null = null;
  const folderList = (use: 'folders' | 'known') => {
    if (!cached || cached.used.has(use)) cached = { promise: readFolders(), used: new Set() };
    cached.used.add(use);
    return cached.promise;
  };

  /** The item shape of a folder read: the id and the folder only. */
  const FOLDER_ONLY = {
    ...MESSAGE_SHAPE,
    BaseShape: 'IdOnly',
    // An item's folder is `ItemParentId`; `ParentFolderId` adds nothing to an item (2026-12-06).
    AdditionalProperties: [{ __type: 'PropertyUri:#Exchange', FieldURI: 'ItemParentId' }],
  };
  const itemId = (id: string) => {
    requireSource(typeof id === 'string' && id.length > 0 && id.length <= 1024, 'invalid-outlook-mail-id');
    return { __type: 'ItemId:#Exchange', Id: toEwsId(id) };
  };

  /**
   * The one item of a `GetItem` answer for the message `id`: the parsed success item, or null on `ErrorItemNotFound`.
   * The frame of the answer is checked first (another form is `BrowserNeedsUpdateError`). A refusal of this 1 message,
   * or a message of another form, is a fault of the message (make-source-imports-resilient D1): a `SourceItemError`.
   */
  async function getItem<T>(id: string, success: z.ZodType<T>, base: string): Promise<T | null> {
    const answer = await call('GetItem', {
      ItemShape: base === 'IdOnly' ? FOLDER_ONLY : MESSAGE_SHAPE,
      ItemIds: [itemId(id)],
    });
    const items = parseShape(owaResponseItemsFrame, answer, 'outlook.GetItem').Body.ResponseMessages.Items;
    if (items.length !== 1) throw new BrowserNeedsUpdateError('outlook.GetItem');
    const refused = owaErrorItemShape.safeParse(items[0]);
    if (refused.success) {
      // The one proof that a message no longer exists (D137).
      if (refused.data.ResponseCode === 'ErrorItemNotFound') return null;
      if (refused.data.ResponseCode === 'ErrorInvalidIdMalformed')
        throw new OutlookGraphError('outlook-mail-invalid-response', 200, null);
      logRefusal('message', refused.data.ResponseCode);
      throw new SourceItemError('outlook-mail-message-unavailable', 'message', id);
    }
    const item = success.safeParse(items[0]);
    if (!item.success) throw new SourceItemError('outlook-mail-message-unreadable', 'message', id);
    return item.data;
  }

  /**
   * One `GetConversationItems` call: 1 answer item for each asked conversation, in the asked order. Each answer item
   * is checked on its own (make-source-imports-resilient D2): an item of another form is null. Without `ShapeName`
   * the messages have their full `Body`; the web app's `ItemPart` shape gives only the new part of each message.
   */
  async function conversationBatch(
    ids: readonly string[],
    order: 'DateOrderAscending' | 'DateOrderDescending',
  ): Promise<Array<z.infer<typeof owaConversationAnswerShape> | null>> {
    const where = 'outlook.GetConversationItems';
    const answer = parseItems(
      {
        frame: owaResponseItemsFrame,
        items: (frame) => frame.Body.ResponseMessages.Items,
        item: owaConversationAnswerShape,
        // The answer items follow the asked order, so the caller knows the id of each.
        key: () => null,
      },
      await call('GetConversationItems', {
        Conversations: ids.map((id) => ({
          __type: 'ConversationRequestType:#Exchange',
          ConversationId: { __type: 'ItemId:#Exchange', Id: toEwsId(id) },
        })),
        ItemShape: MESSAGE_SHAPE,
        SortOrder: order,
        MaxItemsToReturn: CONVERSATION_ITEMS_MAX,
      }),
      where,
    );
    const out = new Array<z.infer<typeof owaConversationAnswerShape> | null>(ids.length).fill(null);
    if (answer.items.length + answer.bad.length !== ids.length) throw new BrowserNeedsUpdateError(where);
    const bad = new Set(answer.bad.map((b) => b.index));
    let next = 0;
    for (let i = 0; i < ids.length; i++) if (!bad.has(i)) out[i] = answer.items[next++]!;
    return out;
  }

  /**
   * What Outlook gave for 1 conversation of a batch (make-source-imports-resilient 8.2). A refusal or an answer of
   * another form is a fault of this 1 conversation: the connector's item guard asks again alone, then sets it aside.
   * A conversation that no longer exists has no messages; nothing is deleted on that alone.
   */
  async function conversationRead(
    id: string,
    answer: z.infer<typeof owaConversationAnswerShape> | null,
  ): Promise<OwaConversationRead> {
    if (answer === null)
      return { id, error: new SourceItemError('outlook-mail-conversation-unreadable', 'thread', id) };
    if (answer.ResponseClass !== 'Success' || !('Conversation' in answer)) {
      if (answer.ResponseCode === 'ErrorItemNotFound') return { id, items: [], bad: [] };
      logRefusal('conversation', answer.ResponseCode);
      return { id, error: new SourceItemError('outlook-mail-conversation-unavailable', 'thread', id) };
    }
    const nodes = [...answer.Conversation.ConversationNodes];
    const total = answer.Conversation.TotalConversationNodesCount;
    if (typeof total === 'number' && nodes.length < total) {
      // The answer stopped at the service's item limit. The conversation alone, newest first, adds the newest
      // messages, so a catch-up never misses them. A conversation of more than twice the limit keeps a gap in its
      // middle.
      const [alone] = await conversationBatch([id], 'DateOrderDescending');
      if (alone?.ResponseClass === 'Success' && 'Conversation' in alone)
        nodes.push(...alone.Conversation.ConversationNodes);
    }
    const items: OwaConversationItem[] = [];
    const bad: Array<string | null> = [];
    const seen = new Set<string>();
    for (const node of nodes) {
      // Each message is checked on its own: 1 message of another form is set aside, and the others are read.
      const messages = parseItems(
        { frame: z.array(z.unknown()), items: (all) => all, item: owaMessageShape, key: messageKeyOf },
        node.Items,
        'outlook.GetConversationItems',
      );
      for (const m of messages.items) {
        if (seen.has(m.ItemId.Id)) continue;
        seen.add(m.ItemId.Id);
        items.push(owaToGraphMessage(m, origin));
      }
      for (const { key } of messages.bad) {
        if (key !== null && seen.has(key)) continue;
        if (key !== null) seen.add(key);
        bad.push(key === null ? null : toRestId(key));
      }
    }
    return { id, items, bad };
  }

  async function messageItem(id: string): Promise<OwaConversationItem | null> {
    const item = await getItem(id, owaGetItemSuccessShape, 'AllProperties');
    if (item === null) return null;
    return owaToGraphMessage(item.Items[0]!, origin);
  }

  return {
    async me() {
      await app.open();
      const address = app.address();
      return { id: address, userPrincipalName: address, mail: address, proxyAddresses: [] };
    },
    async wellKnownFolderIds() {
      const out: Partial<Record<OutlookFolderRole, string>> = {};
      for (const f of await folderList('known'))
        if (f.role && (OUTLOOK_FOLDER_ROLES as readonly string[]).includes(f.role))
          out[f.role as OutlookFolderRole] = f.id;
      return out;
    },
    async folders() {
      return (await folderList('folders')).map(({ id, parentFolderId, displayName }) => ({
        id,
        parentFolderId,
        displayName,
      }));
    },
    async conversationPage(folderId, cursor): Promise<OwaConversationPage> {
      const offset = cursor === null ? 0 : Number(cursor);
      requireSource(Number.isSafeInteger(offset) && offset >= 0, 'invalid-outlook-mail-cursor');
      const listing = await call('FindConversation', {
        ParentFolderId: {
          __type: 'TargetFolderId:#Exchange',
          BaseFolderId: { __type: 'FolderId:#Exchange', Id: toEwsId(folderId) },
        },
        // The real app's `IdOnly` conversation has no delivery time (2026-12-06): ask for it.
        ConversationShape: {
          __type: 'ConversationResponseShape:#Exchange',
          BaseShape: 'IdOnly',
          AdditionalProperties: [{ __type: 'PropertyUri:#Exchange', FieldURI: 'ConversationLastDeliveryTime' }],
        },
        SortOrder: [
          {
            __type: 'SortResults:#Exchange',
            Order: 'Descending',
            Path: { __type: 'PropertyUri:#Exchange', FieldURI: 'ConversationLastDeliveryTime' },
          },
        ],
        Paging: {
          __type: 'IndexedPageView:#Exchange',
          BasePoint: 'Beginning',
          Offset: offset,
          MaxEntriesReturned: CONVERSATION_PAGE,
        },
      });
      const where = 'outlook.FindConversation';
      const answer = parseItems(
        {
          frame: owaFindConversationFrame,
          items: (frame) => ('Conversations' in frame.Body ? frame.Body.Conversations : []),
          item: owaConversationEntryShape,
          key: (raw) => entryKeyOf(raw, 'ConversationId'),
        },
        listing,
        where,
      );
      const body = answer.frame.Body;
      // Outlook answered and refused the list of this 1 folder: the connector sets the folder aside and walks on.
      if (body.ResponseClass !== 'Success' || !('Conversations' in body)) {
        logRefusal('folder', body.ResponseCode);
        throw new SourceItemError('outlook-mail-folder-unavailable', 'folder', folderId);
      }
      const conversations = answer.items.map((c) => ({
        id: toRestId(c.ConversationId.Id),
        lastDeliveryMs: Date.parse(c.LastDeliveryTime),
      }));
      const listed = body.Conversations.length;
      // A page that does not move the offset forward would repeat for ever.
      if (listed && body.IndexedOffset <= offset) throw new BrowserNeedsUpdateError(where);
      const more = listed > 0 && body.IndexedOffset < body.TotalConversationsInView;
      const bad = answer.bad.map(({ key }) => (key === null ? null : toRestId(key)));
      return { conversations, next: more ? String(body.IndexedOffset) : null, ...(bad.length ? { bad } : {}) };
    },
    async conversationItems(conversationIds) {
      const out: OwaConversationRead[] = [];
      for (let i = 0; i < conversationIds.length; i += CONVERSATION_BATCH) {
        const batch = conversationIds.slice(i, i + CONVERSATION_BATCH);
        const answers = await conversationBatch(batch, 'DateOrderAscending');
        for (const [j, answer] of answers.entries()) out.push(await conversationRead(batch[j]!, answer));
      }
      return out;
    },
    async message(id) {
      return (await messageItem(id))?.message ?? null;
    },
    async messageFolder(id) {
      const item = await getItem(id, owaItemFolderSuccess, 'IdOnly');
      if (item === null) return null;
      return toRestId(item.Items[0]!.ParentFolderId.Id);
    },
    async findByInternetMessageId(internetMessageId, folderIds) {
      requireSource(
        internetMessageId.length > 0 && internetMessageId.length <= 1024 && folderIds.length <= 1_000,
        'invalid-outlook-mail-id',
      );
      const found: string[] = [];
      // 1 search of each folder: the service searches 1 folder level for each call (Traversal Shallow).
      for (const folderId of folderIds) {
        const answer = (await call('FindItem', {
          ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'IdOnly' },
          ParentFolderIds: [{ __type: 'FolderId:#Exchange', Id: toEwsId(folderId) }],
          Traversal: 'Shallow',
          Paging: { __type: 'IndexedPageView:#Exchange', BasePoint: 'Beginning', Offset: 0, MaxEntriesReturned: 10 },
          Restriction: {
            __type: 'RestrictionType:#Exchange',
            Item: {
              __type: 'IsEqualTo:#Exchange',
              Item: { __type: 'PropertyUri:#Exchange', FieldURI: 'InternetMessageId' },
              FieldURIOrConstant: {
                __type: 'FieldURIOrConstantType:#Exchange',
                Item: { __type: 'Constant:#Exchange', Value: internetMessageId },
              },
            },
          },
        })) as { Body?: { ResponseMessages?: { Items?: unknown } } } | null;
        const items = answer?.Body?.ResponseMessages?.Items;
        const item = Array.isArray(items) ? (items[0] as Record<string, unknown> | undefined) : undefined;
        // A folder that no longer exists holds nothing; any other failure is no answer.
        if (item?.ResponseClass !== 'Success') {
          if (item?.ResponseCode === 'ErrorItemNotFound' || item?.ResponseCode === 'ErrorFolderNotFound') continue;
          throw new OutlookGraphError('outlook-mail-unavailable', 200, null);
        }
        const listed = (item.RootFolder as { Items?: unknown } | undefined)?.Items;
        if (!Array.isArray(listed)) throw new BrowserNeedsUpdateError('outlook.FindItem');
        for (const entry of listed) {
          const id = (entry as { ItemId?: { Id?: unknown } } | null)?.ItemId?.Id;
          if (typeof id !== 'string' || id.length === 0) throw new BrowserNeedsUpdateError('outlook.FindItem');
          found.push(toRestId(id));
        }
      }
      return [...new Set(found)];
    },
    async messageReadFlags(ids) {
      const flags = new Map<string, { parentFolderId: string; isRead: boolean }>();
      if (!ids.length) return flags;
      requireSource(ids.length <= OWA_FOLDER_BATCH, 'invalid-outlook-mail-id');
      const answer = parseShape(
        owaItemFoldersShape,
        await call('GetItem', {
          ItemShape: {
            ...FOLDER_ONLY,
            AdditionalProperties: [
              ...FOLDER_ONLY.AdditionalProperties,
              { __type: 'PropertyUri:#Exchange', FieldURI: 'IsRead' },
            ],
          },
          ItemIds: ids.map(itemId),
        }),
        'outlook.GetItem',
      );
      const requested = new Set(ids);
      for (const reply of answer.Body.ResponseMessages.Items) {
        if (reply.ResponseClass !== 'Success' || !('Items' in reply)) continue;
        const item = reply.Items[0]!;
        if (!item.ItemId || typeof item.IsRead !== 'boolean') continue;
        const id = toRestId(item.ItemId.Id);
        if (requested.has(id)) flags.set(id, { parentFolderId: toRestId(item.ParentFolderId.Id), isRead: item.IsRead });
      }
      return flags;
    },
    async messageFolders(ids) {
      if (ids.length === 0) return new Map();
      requireSource(ids.length <= OWA_FOLDER_BATCH, 'invalid-outlook-mail-id');
      const answer = parseShape(
        owaItemFoldersShape,
        await call('GetItem', { ItemShape: FOLDER_ONLY, ItemIds: ids.map(itemId) }),
        'outlook.GetItem',
      );
      const items = answer.Body.ResponseMessages.Items;
      if (items.length !== ids.length) throw new BrowserNeedsUpdateError('outlook.GetItem');
      const out = new Map<string, string | null>();
      for (const [i, item] of items.entries()) {
        if (item.ResponseClass === 'Success' && 'Items' in item)
          out.set(ids[i]!, toRestId(item.Items[0]!.ParentFolderId.Id));
        // The one proof that a message no longer exists (D137). Any other error leaves the id unanswered.
        else if (item.ResponseCode === 'ErrorItemNotFound') out.set(ids[i]!, null);
      }
      return out;
    },
    async attachments(messageId) {
      const found = await messageItem(messageId);
      if (found === null) throw new OutlookGraphError('outlook-mail-invalid-response', 404, null);
      return found.attachments;
    },
    async downloadAttachment(messageId, attachmentId, kind, path, signal, maxBytes) {
      requireSource(
        messageId.length > 0 && attachmentId.length > 0 && attachmentId.length <= 1024 && isAbsolute(path),
        'invalid-outlook-mail-attachment',
      );
      signal.throwIfAborted();
      // Explicit MIME shapes on this route return HTTP 400. Read the item's default representation once.
      const raw = await call('GetAttachment', {
        AttachmentIds: [{ __type: 'AttachmentId:#Exchange', Id: toEwsId(attachmentId) }],
      });
      const parsed = owaGetAttachmentShape.safeParse(raw);
      if (!parsed.success) {
        attachmentDiagnostic('stage=shape category=changed-shape');
        throw new SourceContractError('outlook-mail-attachment-shape-changed');
      }
      const answer = parsed.data;
      const item = answer.Body.ResponseMessages.Items[0];
      if (!item || item.ResponseClass !== 'Success' || !('Attachments' in item)) {
        attachmentDiagnostic(
          `stage=shape category=item-refused provider=${item?.ResponseCode === 'ErrorItemNotFound' ? 'not-found' : 'other'}`,
        );
        throw new SourceContractError('outlook-mail-attachment-item-refused');
      }
      const attachment = item.Attachments[0]!;
      if (attachment.AttachmentId.Id !== toEwsId(attachmentId))
        throw new SourceContractError('outlook-mail-attachment-shape-changed');
      const encoded = kind === 'item' ? attachment.Item?.MimeContent?.Value : attachment.Content;
      if (kind === 'item' && attachment.__type === 'ItemAttachment:#Exchange' && attachment.Item && encoded == null) {
        const preview = outlookItemPreview(attachment.Item);
        if (preview) {
          requireSource(maxBytes === undefined || preview.length < maxBytes, 'attachment-auto-size-limit');
          signal.throwIfAborted();
          await writeFile(path, preview, { mode: 0o600, flag: 'wx', signal });
          attachmentDiagnostic('stage=decode category=item-preview');
          return { preview: true as const, bytes: preview.length };
        }
      }
      if (
        typeof encoded !== 'string' ||
        (kind === 'item' && !encoded) ||
        encoded.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)
      ) {
        attachmentDiagnostic(
          `stage=decode category=missing-bytes class=${kind === 'item' ? 'item' : 'file'} content=${typeof attachment.Content === 'string'} item=${attachment.Item !== null && attachment.Item !== undefined} mime=${attachment.Item?.MimeContent !== undefined}`,
        );
        throw new SourceContractError('outlook-mail-attachment-missing-bytes');
      }
      const bytes = Buffer.from(encoded, 'base64');
      signal.throwIfAborted();
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx', signal });
      return bytes.length;
    },
  };
}
