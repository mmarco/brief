/**
 * Apple Mail acquisition through the account's signed-in iCloud Mail web app (add-browser-session-sources D5, D5a,
 * D7, D8, task 10.2). The client calls the Mail app's own service (`mailws2` on the account's `mccgateway` host) from
 * inside the app's page (`createIcloudSession`).
 *
 * Read only, and never "mark as read": every request is checked against `ICLOUD_MAIL_CALLS` before it starts. A
 * message's header block and text parts come from `message/get` with `dontMarkAsRead: true`, the call the web app itself
 * makes to show a message. That call gives a binary part as text with each byte over 0x7f replaced (seen 2026-12-06),
 * so an attachment's bytes come from the raw message download (`message/download`), exact to the byte. Its effect on an
 * unread message is not proven, so `partBytes` downloads only a message that the service lists as read (\Seen); an
 * unread message's attachment stays "not downloaded" until it is read. A lost session throws
 * `BrowserSignInNeededError`; a list or a page of another form throws `BrowserNeedsUpdateError`.
 *
 * The reads of 1 message and the list of 1 folder fail alone (make-source-imports-resilient 11.2): a refusal (4xx) of
 * a thread or message read, or an answer of another form for 1 message, throws a `SourceItemError` of a message with
 * no key (the connector gives it the message's key); a refusal of a folder's list throws one of that folder. A 5xx
 * after the session's retries stays `IcloudUnavailableError`, and the connector decides whether it fails 1 item
 * (`icloudServerFailed`). A slow-down (429, 503), no answer and a lost session still end the run.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import {
  createIcloudSession,
  IcloudUnavailableError,
  type IcloudSession,
} from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import { SourceItemError } from '../../../source/itemErrors';
import { attachmentIdOf, rawPartBytes } from '../../gmail/browser/rawMessage';
import type {
  IcloudMailbox,
  IcloudMailChangePoint,
  IcloudMailItem,
  IcloudMailPart,
  IcloudMailReads,
} from '../source-client';
import {
  eventListShape,
  mailboxesShape,
  messageGetShape,
  messagesShape,
  threadFrameShape,
  threadMessageShape,
  threadMessageUid,
  threadSearchShape,
} from './shapes';

const MAIL = '/mailws2/v1';
/** The Mail calls that acquisition may make. None of them changes a message, a flag or a folder. */
export const ICLOUD_MAIL_CALLS: readonly string[] = Object.freeze([
  `POST ${MAIL}/geqs/query`,
  `POST ${MAIL}/thread/get`,
  `POST ${MAIL}/thread/search`,
  `POST ${MAIL}/message/get`,
  `POST ${MAIL}/event/list`,
  // Only for a message that the service lists as read (`partBytes`).
  `GET ${MAIL}/message/download`,
]);

export interface IcloudMailClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  account: string;
  beforeRequest?: () => void;
  /** A write session passes 1: the call is not repeated after a lost answer. */
  maxAttempts?: number;
}

/** The session headers of a call in `folder` with no change point: the answer is the folder's state now. */
export const freshSession = (folder: string | null) => ({
  folder,
  modseq: null,
  threadmodseq: null,
  condstore: 1,
  qresync: 1,
  threadmode: 1,
});

/** The UIDs of the `* VANISHED` events of a folder: `* VANISHED 3:5,9` and `* VANISHED (EARLIER) 3:5,9`. */
/** The path of the account's mail preferences on the `mcc` service. */
export const ICLOUD_MAIL_PREFERENCES = /^\/cc\/mail\/v1\/account\/\d+\/preference\/web\/all$/;

export function vanishedUids(events: readonly string[]): number[] {
  const uids: number[] = [];
  for (const event of events) {
    const match = /^\*\s+VANISHED\s+(?:\(EARLIER\)\s+)?([\d:,]+)\s*$/i.exec(event.trim());
    if (!match) continue;
    for (const range of match[1]!.split(',')) {
      const [a, b] = range.split(':').map(Number);
      if (a === undefined || !Number.isSafeInteger(a)) continue;
      const end = b !== undefined && Number.isSafeInteger(b) ? b : a;
      // A range wider than a folder can hold is not a real removal list.
      if (end < a || end - a > 1_000_000) continue;
      for (let uid = a; uid <= end; uid++) uids.push(uid);
    }
  }
  return uids;
}

function partOf(p: {
  partId: string;
  contentType?: string | undefined;
  params?: string | undefined;
  encoding?: string | undefined;
  size: number;
  isAttach: boolean;
  disposition?: string | undefined;
  fileName?: string | undefined;
  contentId?: string | undefined;
}): IcloudMailPart {
  return {
    partId: p.partId,
    contentType: (p.contentType ?? 'application/octet-stream').toLowerCase(),
    params: p.params ?? null,
    encoding: p.encoding ?? null,
    size: p.size,
    isAttach: p.isAttach,
    disposition: p.disposition ?? null,
    fileName: p.fileName ?? null,
    contentId: p.contentId ?? null,
  };
}

/**
 * The decoded bytes of the part that an IMAP section number names (`2`, `1.2`) in a raw message. The MIME walk numbers
 * a multipart's children from 0, IMAP from 1; a message that is not multipart has its 1 part as section `1`.
 */
export function imapPartBytes(raw: Buffer, section: string): Buffer | null {
  if (!/^\d+(\.\d+)*$/.test(section)) return null;
  const walk = section
    .split('.')
    .map((n) => String(Number(n) - 1))
    .join('.');
  return rawPartBytes(raw, attachmentIdOf(walk)) ?? (section === '1' ? rawPartBytes(raw, attachmentIdOf('')) : null);
}

/** The ms of a `Date` header value, or null. */
const dateOf = (value: string | undefined): number | null => {
  const ms = value ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? ms : null;
};

/**
 * A 5xx after the session's retries that is not a slow-down (429, 503) and not a call with no answer: iCloud failed
 * this 1 read. The connector sets the message or the folder of that read aside with its transport code.
 */
export function icloudServerFailed(error: unknown): boolean {
  return (
    error instanceof IcloudUnavailableError &&
    !error.timedOut &&
    error.status !== null &&
    error.status >= 500 &&
    error.status !== 503
  );
}

/** The code of a message read that iCloud refused (4xx), or whose answer has another form. */
const MESSAGE_UNREADABLE = 'apple-mail-message-unreadable';

export function createIcloudMailBrowserClient(
  page: Page,
  o: IcloudMailClientOptions,
): IcloudMailReads & {
  session: IcloudSession;
  sendFrom(): Promise<string>;
  rawMessage(folder: string, uid: number): Promise<Buffer | null>;
} {
  const session = createIcloudSession(page, {
    origins: o.origins,
    account: o.account,
    pacer: o.pacer,
    signal: o.signal,
    where: 'icloud.mail',
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    ...(o.maxAttempts ? { maxAttempts: o.maxAttempts } : {}),
    assertCall: (method, service, path) => {
      // The mail preferences, for the From address: a read.
      if (service === 'mcc' && method === 'GET' && ICLOUD_MAIL_PREFERENCES.test(path)) return;
      if (service !== 'mccgateway' || !ICLOUD_MAIL_CALLS.includes(`${method} ${path}`))
        throw new Error('icloud-mail-call-not-allowed');
    },
  });
  /**
   * 1 Mail call. A status that is not 200 throws `refused()` when given (a read of 1 item), and
   * `BrowserNeedsUpdateError` otherwise.
   */
  const call = async (
    path: string,
    json: unknown,
    where: string,
    query?: Record<string, string>,
    refused?: () => Error,
  ) => {
    const response = await session.call('mccgateway', {
      method: 'POST',
      path: `${MAIL}${path}`,
      json,
      contentType: 'application/json',
      ...(query ? { query } : {}),
    });
    if (response.status !== 200) throw refused ? refused() : new BrowserNeedsUpdateError(where);
    return response.json;
  };
  const messageRefused = () => new SourceItemError(MESSAGE_UNREADABLE, 'message', null);
  const partMissing = () => new SourceItemError('apple-mail-part-missing', 'attachment', null);
  /** The listed messages of 1 folder that match `and`, newest first. */
  const listed = async (mailbox: IcloudMailbox, and: unknown[], extra: Record<string, unknown>, intent: string) => {
    const json = await call(
      '/geqs/query',
      {
        domain: 'email',
        predicate: { type: 'eq', expression: { property: 'mboxRef' }, value: mailbox.id, and: [notDeleted, ...and] },
        properties: ['identifier', 'uid', 'appleThrid', 'flags', 'stateInternalDate', 'rfc822Size', 'hasAttachment'],
        ...extra,
      },
      'icloud.mail.list',
      { clientIntent: intent },
      () => new SourceItemError('apple-mail-folder-refused', 'folder', mailbox.name),
    );
    return parseShape(messagesShape, json, 'icloud.mail.list').domainObjects.map((m): IcloudMailItem => ({
      identifier: m.identifier,
      uid: m.uid,
      threadId: m.appleThrid,
      flags: m.flags,
      // The service answers this date in seconds; its predicates compare milliseconds (seen 2026-12-06).
      receivedAt: m.stateInternalDate < 1e11 ? m.stateInternalDate * 1000 : m.stateInternalDate,
      size: m.rfc822Size ?? 0,
      hasAttachment: m.hasAttachment === true,
    }));
  };
  const notDeleted = { type: 'eq', expression: { type: 'fieldOf', property: 'flags', value: 'DELETED' }, value: false };

  return {
    session,
    async account() {
      return (await session.open()).address;
    },
    async sendFrom() {
      const ctx = await session.open();
      const response = await session.call('mcc', {
        method: 'GET',
        path: `/cc/mail/v1/account/${ctx.dsid}/preference/web/all`,
        query: { userEntryPoint: '/mail/load' },
      });
      const shared = (response.json as { sharedPreference?: { sendMailFromAddress?: unknown } } | null)
        ?.sharedPreference;
      const value = shared?.sendMailFromAddress;
      if (response.status !== 200 || typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
        throw new BrowserNeedsUpdateError('icloud.mail.from');
      return value.toLowerCase();
    },
    async mailboxes() {
      const json = await call(
        '/geqs/query',
        {
          domain: 'mailbox',
          includeLabels: false,
          predicate: { type: 'eq', expression: { type: 'property', property: 'isMboxDeleted' }, value: false },
          properties: ['identifier', 'name', 'uidValidity', 'unseenCount', 'messageCount'],
        },
        'icloud.mail.mailboxes',
        { clientIntent: 'fetchMailboxCountQuery' },
      );
      return parseShape(mailboxesShape, json, 'icloud.mail.mailboxes').domainObjects.map((m) => ({
        id: m.identifier,
        name: m.name,
        uidValidity: m.uidValidity,
        messageCount: m.messageCount ?? 0,
        unseenCount: m.unseenCount ?? 0,
      }));
    },
    list(mailbox, { since, before, limit }) {
      return listed(
        mailbox,
        [
          { expression: { property: 'stateInternalDate' }, value: Math.max(0, since - 1), type: 'gt' },
          ...(before === null ? [] : [{ expression: { property: 'stateInternalDate' }, value: before, type: 'lt' }]),
        ],
        { limit, orderby: { expressions: [{ property: 'stateInternalDate', type: 'property' }], ascending: false } },
        'fetchMailboxMessages',
      );
    },
    listUids(mailbox, uids) {
      return listed(
        mailbox,
        [{ type: 'in', expression: { property: 'uid' }, value: [...uids] }],
        {},
        'fetchMessageListByUids',
      );
    },
    async thread(folder, threadId) {
      const json = await call(
        '/thread/get',
        { threadId, includeLabelIds: false, sessionHeaders: freshSession(folder) },
        'icloud.mail.thread',
        undefined,
        messageRefused,
      );
      // The frame of another form stops the account; 1 message of another form fails only that message.
      const answer = parseItems(
        {
          frame: threadFrameShape,
          items: (frame) => frame.messageMetadataList,
          item: threadMessageShape,
          key: threadMessageUid,
        },
        json,
        'icloud.mail.thread',
      );
      return {
        messages: answer.items.map((m) => ({
          uid: Number(m.uid),
          folder: m.folder,
          subject: m.subject,
          from: m.from,
          to: m.to,
          cc: m.cc,
          bcc: m.bcc,
          sentAt: dateOf(m.sentDate),
          receivedAt: Number.isFinite(m.date) ? m.date : null,
          flags: m.flags,
          messageId: m.messageId ?? null,
          parts: m.parts.map(partOf),
        })),
        bad: answer.bad.map((entry) => entry.key),
      };
    },
    async content(folder, uid, partIds) {
      const json = await call(
        '/message/get',
        { uid: String(uid), parts: [...partIds], dontMarkAsRead: true, sessionHeaders: freshSession(folder) },
        'icloud.mail.message',
        undefined,
        messageRefused,
      );
      // The answer of 1 message read is that message's own form: another form fails only that message.
      const parsed = messageGetShape.safeParse(json);
      if (!parsed.success) throw messageRefused();
      const answer = parsed.data;
      const parts: Record<string, string> = {};
      for (const id of partIds) {
        const found = answer.parts.find((p) => p.guid.endsWith(`-${id}`));
        if (found) parts[id] = found.content;
      }
      return { header: answer.longHeader, parts };
    },
    /**
     * The exact raw message (`message/download`), or null when the folder does not hold the UID. Only a message that the
     * service lists as read (\Seen) is downloaded: the download's effect on an unread message is not proven.
     */
    async rawMessage(folder: string, uid: number): Promise<Buffer | null> {
      const box = (await this.mailboxes()).find((b) => b.name === folder);
      if (!box) return null;
      const listed = await call(
        '/geqs/query',
        {
          domain: 'email',
          predicate: {
            type: 'eq',
            expression: { property: 'mboxRef' },
            value: box.id,
            and: [notDeleted, { type: 'in', expression: { property: 'uid' }, value: [uid] }],
          },
          properties: ['identifier', 'uid', 'appleThrid', 'flags', 'stateInternalDate'],
        },
        'icloud.mail.list',
        { clientIntent: 'fetchMessageListByUids' },
      );
      const item = parseShape(messagesShape, listed, 'icloud.mail.list').domainObjects.find((m) => m.uid === uid);
      if (!item) return null;
      if ((item.flags & 32) === 0) throw new Error('mail-file-not-downloaded');
      const head = await call(
        '/message/get',
        { uid: String(uid), parts: [], dontMarkAsRead: true, sessionHeaders: freshSession(folder) },
        'icloud.mail.part',
      );
      // No download id for this 1 message: only its files fail (make-source-imports-resilient 11.4, D9).
      const guid = (head as { guid?: unknown } | null)?.guid;
      if (typeof guid !== 'string' || guid.length === 0) throw partMissing();
      return session.bytes('mccgateway', `${MAIL}/message/download`, { guid, filename: 'message.eml' });
    },
    async partBytes(folder, uid, partId) {
      const raw = await this.rawMessage(folder, uid);
      if (raw === null) throw new Error('mail-file-not-downloaded');
      // The raw message does not hold the part that its part list names: only this file fails, and the pass goes on.
      const bytes = imapPartBytes(raw, partId);
      if (bytes === null) throw partMissing();
      return bytes;
    },
    async changePoint(folder) {
      const json = await call(
        '/thread/search',
        {
          responseType: 'THREAD_DIGEST',
          includeFolderStatus: false,
          maxResults: 1,
          sessionHeaders: freshSession(folder),
        },
        'icloud.mail.search',
      );
      const headers = parseShape(threadSearchShape, json, 'icloud.mail.search').sessionHeaders;
      return { modseq: headers.modseq, threadmodseq: headers.threadmodseq };
    },
    async vanished(folder, since: IcloudMailChangePoint) {
      const response = await session.call('mccgateway', {
        method: 'POST',
        path: `${MAIL}/event/list`,
        json: { sessionHeaders: { ...freshSession(folder), modseq: since.modseq, threadmodseq: since.threadmodseq } },
        contentType: 'application/json',
      });
      const code = (response.json as { errorCode?: unknown } | null)?.errorCode;
      if (code === 'MODSEQ_TOO_OLD') return { expired: true };
      if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.mail.events');
      const answer = parseShape(eventListShape, response.json, 'icloud.mail.events');
      return {
        uids: vanishedUids(answer.events),
        modseq: answer.sessionHeaders.modseq,
        threadmodseq: answer.sessionHeaders.threadmodseq,
      };
    },
  };
}
