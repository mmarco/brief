/**
 * iCloud Mail writes through the account's signed-in iCloud Mail web app (add-browser-session-sources D6, task 10.4).
 * The writer calls the web app's own service methods from inside the app's page, as the app does when the user saves
 * a draft and sends it:
 *
 * - Save a draft: `mailws2/v1/message/savedraft` with the message fields; a reply names the original message and its
 *   reply mode. The answer names the draft's UID in Drafts. A change of a draft names the earlier draft.
 * - Send: `mailws2/v1/draft/send` with the draft's id (`Drafts/<uid>`), through `runWriteStep`: the recipients are read back from
 *   the stored draft's header block first, the call is made once, and the send is confirmed only when Sent Messages
 *   lists the message (Subject and To). No confirmation in time is `unknown`, and nothing is sent again.
 *
 * Every write call has 1 attempt (`maxAttempts: 1`): a call whose answer was lost is never repeated. Reads use the read
 * calls of the client and never mark a message read.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import type { BrowserAccountState } from '../../../shared/web/browserSession';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createIcloudSession, IcloudUnavailableError } from '../../../shared/node/browser-session/icloud';
import { createPacer, PACING, type Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { runWriteStep, type WriteStepOutcome } from '../../../shared/node/browser-session/writeStep';
import { randomUUID } from 'node:crypto';
import { SourceItemError } from '../../../source/itemErrors';
import { decodeHeaderValue } from '../../gmail/browser/rawMessage';
import { parseAddressList } from '../../gmail/message';
import { createIcloudMailBrowserClient, freshSession, ICLOUD_MAIL_CALLS } from './client';
import { parseHeaderBlock } from './connector';

const MAIL = '/mailws2/v1';
/** The write methods of the writer, beside the read calls of the client. */
export const ICLOUD_MAIL_WRITE_CALLS: readonly string[] = Object.freeze([
  `POST ${MAIL}/message/part`,
  `POST ${MAIL}/message/savedraft`,
  `POST ${MAIL}/draft/send`,
  `POST ${MAIL}/thread/move`,
]);
const DRAFTS = 'Drafts';
const SENT = 'Sent Messages';
/** The folder of a deleted message: the web app's own Delete moves a thread here (seen 2026-12-07). */
const TRASH = 'Deleted Messages';

/** A file for a draft. */
export interface IcloudFile {
  name: string;
  mimeType: string;
  bytes: Buffer;
}

/** A file part that iCloud Mail holds for the next draft save (`message/part`). */
export interface IcloudUploadedPart {
  guid: string;
  name: string;
  datatype: string;
  url: string;
  size: number;
}

export interface IcloudDraftFields {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  html: string;
  /** The uploaded file parts of the draft. */
  attachments?: readonly IcloudUploadedPart[];
}

/** The message a reply answers: its folder and UID, and its Message-ID for the reply's headers. */
export interface IcloudReplyTarget {
  folder: string;
  uid: number;
  messageId: string | null;
  /** The reply's References: the answered message's references and its Message-ID. Default: its Message-ID. */
  references?: readonly string[];
}

export interface IcloudDraftReadBack {
  uid: number;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  messageId: string | null;
}

export interface IcloudMailWriterOptions {
  origins: ProviderOriginSet;
  /** The Apple Account's address: the From of every message. */
  account: string;
  clock: Clock;
  signal: AbortSignal;
  confirmTimeoutMs: number;
  /** The account's browser state, read just before a send. */
  sessionState(): BrowserAccountState;
  /** The pace of the account's requests. Default: the Apple pace (D8). */
  pacer?: Pacer;
  /** The time limit of 1 write call in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). A write past it is uncertain. */
  callTimeoutMs?: number;
}

const addresses = (header: string | undefined): string[] =>
  parseAddressList(decodeHeaderValue(header ?? '')).map((a) => a.email.toLowerCase());

/**
 * A write call whose answer asked for a sign-in after the request was sent, or that had no answer within its time
 * limit: iCloud Mail can have applied it, so its outcome is unknown (a saved draft can exist). Its name is the contract
 * with the compose provider.
 */
export class IcloudWriteUncertainError extends Error {
  constructor() {
    super('icloud-mail-write-uncertain');
    this.name = 'IcloudWriteUncertainError';
  }
}

export function createIcloudMailBrowserWriter(page: Page, o: IcloudMailWriterOptions) {
  const pacer = o.pacer ?? createPacer({ ...PACING.apple, clock: o.clock });
  const session = createIcloudSession(page, {
    origins: o.origins,
    account: o.account,
    pacer,
    signal: o.signal,
    where: 'icloud.mail.write',
    maxAttempts: 1,
    ...(o.callTimeoutMs === undefined ? {} : { callTimeoutMs: o.callTimeoutMs }),
    assertCall: (method, service, path) => {
      const call = `${method} ${path}`;
      // The writer's own session makes the write calls only; its reads go through the client.
      if (service !== 'mccgateway' || (!ICLOUD_MAIL_WRITE_CALLS.includes(call) && !ICLOUD_MAIL_CALLS.includes(call)))
        throw new Error('icloud-mail-call-not-allowed');
    },
  });
  const reads = createIcloudMailBrowserClient(page, {
    origins: o.origins,
    pacer,
    signal: o.signal,
    account: o.account,
  });

  /** The status and the service's error code of the last write call, for the check runner. No text. */
  let lastWrite: { status: number; code: string | null } | null = null;
  async function write(
    path: string,
    json: unknown,
    file?: { bytes: Buffer; contentType: string; query: Record<string, string> },
  ): Promise<unknown> {
    // The app session is loaded first: a sign-in needed before the request is a write that did not start.
    await session.open();
    let response: Awaited<ReturnType<typeof session.call>>;
    try {
      response = await session.call(
        'mccgateway',
        file
          ? {
              method: 'POST',
              path: `${MAIL}${path}`,
              bytes: file.bytes,
              contentType: file.contentType,
              query: file.query,
            }
          : { method: 'POST', path: `${MAIL}${path}`, json, contentType: 'application/json' },
      );
    } catch (error) {
      // The request can have reached iCloud Mail before the answer asked for a sign-in (review 14.1, finding 11).
      if (error instanceof BrowserSignInNeededError) throw new IcloudWriteUncertainError();
      // No answer within the call's time limit: the request can have reached iCloud Mail. It is never repeated.
      if (error instanceof IcloudUnavailableError && error.timedOut) throw new IcloudWriteUncertainError();
      throw error;
    }
    const code = (response.json as { errorCode?: unknown } | null)?.errorCode;
    lastWrite = {
      status: response.status,
      code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : null,
    };
    if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.mail.write');
    return response.json;
  }

  let fromAddress: string | null = null;
  /** The account's iCloud Mail From address (its mail preference `sendMailFromAddress`, seen 2026-12-06). */
  async function sendFrom(): Promise<string> {
    fromAddress ??= await reads.sendFrom();
    return fromAddress;
  }

  /** The stored draft's recipients and subject, from its header block. Null when Drafts no longer holds it. */
  async function draft(uid: number): Promise<IcloudDraftReadBack | null> {
    let content;
    try {
      content = await reads.content(DRAFTS, uid, []);
    } catch (error) {
      // A refused read (the draft is gone) or an answer of another form (make-source-imports-resilient 11.2).
      if (error instanceof SourceItemError && error.code === 'apple-mail-message-unreadable') return null;
      throw error;
    }
    const headers = parseHeaderBlock(content.header);
    const value = (name: string) => headers.find((h) => h.name.toLowerCase() === name)?.value;
    return {
      uid,
      to: addresses(value('to')),
      cc: addresses(value('cc')),
      bcc: addresses(value('bcc')),
      subject: decodeHeaderValue(value('subject') ?? ''),
      messageId: value('message-id') ?? null,
    };
  }

  return {
    /** Saves a new draft, or the next version of the draft `replaces`. A reply names the message it answers. */
    async saveDraft(
      fields: IcloudDraftFields,
      opts: { replaces?: number; reply?: IcloudReplyTarget } = {},
    ): Promise<{ uid: number }> {
      const from = await sendFrom();
      // A reply names the message it answers by its Message-ID, read from the message's header block.
      let replyTo: string | null = opts.reply?.messageId ?? null;
      if (opts.reply && !replyTo) {
        const head = await reads.content(opts.reply.folder, opts.reply.uid, []);
        replyTo = parseHeaderBlock(head.header).find((h) => h.name.toLowerCase() === 'message-id')?.value ?? null;
        if (!replyTo) throw new BrowserNeedsUpdateError('icloud.mail.reply');
      }
      // The form of the web app's own draft save (seen 2026-12-06): recipient lists, `htmlBody`, and for a reply its
      // mode and the reply headers.
      const json = await write('/message/savedraft', {
        date: new Date(o.clock.now()).toUTCString().replace('GMT', '-0000'),
        from,
        to: fields.to,
        cc: fields.cc,
        bcc: fields.bcc,
        ...(replyTo
          ? {
              headerInReplyTo: [replyTo],
              headerReferences: opts.reply?.references?.length ? [...opts.reply.references] : [replyTo],
            }
          : {}),
        subject: fields.subject,
        textBody: fields.text,
        htmlBody: fields.html,
        attachments: (fields.attachments ?? []).map((part) => ({
          guid: part.guid,
          name: part.name,
          url: part.url,
          contentID: null,
          size: part.size,
          mailDropExpirationDate: null,
          isMailDropThumbnail: false,
          datatype: part.datatype,
        })),
        ...(opts.replaces !== undefined ? { draftGuid: `${DRAFTS}/${opts.replaces}` } : {}),
        ...(opts.reply ? { mode: 'reply' } : {}),
        webmailClientBuild: 'current',
        isHME: false,
        sessionHeaders: freshSession(null),
      });
      const uid = Number((json as { uid?: unknown } | null)?.uid);
      if (!Number.isSafeInteger(uid) || uid <= 0) throw new BrowserNeedsUpdateError('icloud.mail.savedraft');
      return { uid };
    },
    draft,
    /** The account's iCloud Mail From address (its mail preference). */
    from: sendFrom,
    /**
     * Uploads 1 file for the next draft save, as the web app's attachment button does (`message/part`, seen 2026-12-07).
     * Nothing is stored in a mailbox until a draft save names the part.
     */
    async uploadFile(file: IcloudFile): Promise<IcloudUploadedPart> {
      const ctx = await session.open();
      const json = await write('/message/part', undefined, {
        bytes: file.bytes,
        contentType: file.mimeType || 'application/octet-stream',
        query: {
          'X-id': randomUUID(),
          'X-type': file.mimeType || 'application/octet-stream',
          'X-size': String(file.bytes.length),
          'X-name': file.name,
        },
      });
      const part = (json as { messagePart?: Record<string, unknown> } | null)?.messagePart;
      const text = (key: string): string | null => (typeof part?.[key] === 'string' ? (part[key] as string) : null);
      const guid = text('guid');
      const url = text('url');
      if (!guid || url === null || typeof part?.size !== 'number')
        throw new BrowserNeedsUpdateError('icloud.mail.part');
      const gateway = ctx.services.mccgateway ?? '';
      return {
        guid,
        name: text('name') ?? file.name,
        datatype: text('datatype') ?? file.mimeType,
        url: /^https?:/.test(url) ? url : `${gateway}${url.startsWith('/') ? '' : '/'}${url}`,
        size: file.bytes.length,
      };
    },
    /** The stored draft `uid` as raw RFC 822 bytes, or null when Drafts no longer holds it. */
    raw: (uid: number): Promise<Buffer | null> => reads.rawMessage(DRAFTS, uid),
    /**
     * Discards the draft `uid` as the web app's Delete does: its thread moves from Drafts to Deleted Messages, where it
     * stays recoverable. Only a draft that is alone in its thread in Drafts is moved, so no other draft moves with it.
     */
    async discard(uid: number): Promise<'discarded' | 'gone' | 'not-alone'> {
      const drafts = (await reads.mailboxes()).find((b) => b.name === DRAFTS);
      if (!drafts) throw new BrowserNeedsUpdateError('icloud.mail.discard');
      const held = await reads.list(drafts, { since: 0, before: null, limit: 500 });
      const mine = held.find((item) => item.uid === uid);
      if (!mine) return 'gone';
      if (held.length >= 500 || held.some((item) => item.uid !== uid && item.threadId === mine.threadId))
        return 'not-alone';
      await write('/thread/move', {
        moveMethod: 'DELETE',
        destFolder: TRASH,
        threadIds: [mine.threadId],
        sessionHeaders: freshSession(DRAFTS),
      });
      return (await draft(uid)) === null ? 'discarded' : 'not-alone';
    },
    /** The UID in Sent Messages of the sent message with this Message-ID, sent after `since`, or null. */
    async sentUid(messageId: string, since: number): Promise<number | null> {
      const sent = (await reads.mailboxes()).find((b) => b.name === SENT);
      if (!sent) return null;
      for (const item of await reads.list(sent, { since, before: null, limit: 20 })) {
        const content = await reads.content(SENT, item.uid, []);
        const id = parseHeaderBlock(content.header).find((h) => h.name.toLowerCase() === 'message-id')?.value;
        if (id === messageId) return item.uid;
      }
      return null;
    },
    /**
     * Sends the draft `uid` once (D6): the recipients read back from the stored draft must be exactly `expected`, then
     * `draft/send`, then the message with the draft's exact Message-ID must show in Sent Messages. The UID of the sent message when confirmed.
     */
    async send(
      uid: number,
      expected: { to: string[]; cc: string[]; bcc: string[] },
    ): Promise<{ outcome: WriteStepOutcome; sentUid: number | null }> {
      const started = o.clock.now();
      let held: IcloudDraftReadBack | null = null;
      let sentUid: number | null = null;
      const sent = (await reads.mailboxes()).find((b) => b.name === SENT);
      const outcome = await runWriteStep(
        {
          sessionState: o.sessionState,
          expected: { kind: 'recipients', ...expected },
          async readBack() {
            held = await draft(uid);
            if (!held) throw new BrowserNeedsUpdateError('icloud.mail.draft');
            return {
              target: { kind: 'recipients', to: held.to, cc: held.cc, bcc: held.bcc },
              sendEnabled: held.to.length + held.cc.length + held.bcc.length > 0,
              uncommitted: [],
            };
          },
          async dispatch() {
            // The draft's id as the web app holds it after a save: `Drafts/<uid>` (seen 2026-12-06).
            await write('/draft/send', { messageGuid: `${DRAFTS}/${uid}`, sessionHeaders: freshSession(null) });
          },
          async confirm() {
            // Only the exact Message-ID of the draft that this dispatch sent is proof (review 14.1, finding 6). The same
            // Subject and To is not: an earlier message can have them. Without the draft's Message-ID nothing proves
            // the send, and the outcome stays unknown.
            const messageId = (held as IcloudDraftReadBack | null)?.messageId ?? null;
            if (!sent || messageId === null) return false;
            const items = await reads.list(sent, { since: started - 120_000, before: null, limit: 10 });
            for (const item of items) {
              const content = await reads.content(SENT, item.uid, []);
              const headers = parseHeaderBlock(content.header);
              if (headers.find((h) => h.name.toLowerCase() === 'message-id')?.value === messageId) {
                sentUid = item.uid;
                return true;
              }
            }
            return false;
          },
        },
        { confirmTimeoutMs: o.confirmTimeoutMs, clock: o.clock, signal: o.signal },
      );
      return { outcome, sentUid };
    },
    /** The status and error code of the last write call. */
    lastWrite: () => lastWrite,
    /** The unread count of every folder, for the read-state check of a write run. */
    async unread(): Promise<number> {
      return (await reads.mailboxes()).reduce((sum, box) => sum + box.unseenCount, 0);
    },
  };
}

export type IcloudMailBrowserWriter = ReturnType<typeof createIcloudMailBrowserWriter>;
