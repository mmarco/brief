/**
 * Test-only in-memory Gmail source. One deterministic mailbox per fixture account, read through a `GmailSourceClient`
 * that `fixture.client()` returns. The client answers the same seam as the browser-session client
 * (browser/client.ts) directly from the mailbox model: no page, no network, no process.
 *
 *   getProfile                the mailbox's address and its current history id
 *   listSourceMessages        a page of message ids, newest first; the page token is the next offset
 *   getSourceMessage          one lossless Gmail API resource, checked with validateGmailResource
 *   sourceHistory             the messages added after the start history id, in history order
 *   downloadSourceAttachment  the bytes of one part, written to the path
 *   readMutedThreadPage       one complete page without muted threads
 *
 * Errors follow the browser client: a message the mailbox does not hold throws `GmailSourceAbsentError`, a history id
 * below `FIXTURE_HISTORY_BASE` throws `GmailHistoryExpiredError`, and a part the source cannot supply fails with
 * `attachment-unavailable`.
 */

import { writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { requireSource } from '../../source/contract';
import { GmailHistoryExpiredError } from './errors';
import { encodeBase64Url } from './mime.js';
import type { GmailMessage } from './message.js';
import { GmailSourceAbsentError, type GmailSourceClient } from './source-client';
import { validateGmailResource } from './source-mapper';

/** A file a fixture message carries, as a part of its own. */
export interface FixtureGmailAttachment {
  attachmentId: string;
  filename: string;
  size: number;
  mimeType: string;
  /** The bytes the download writes. Without them the download writes a short HTML stub. */
  dataBase64?: string;
  /** The download fails: a file the source cannot supply (complete-uat-ws07 D2). */
  missing?: boolean;
}

export interface FixtureGmailMessage {
  id: string;
  threadId?: string;
  from: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject: string;
  /** Google's ~200-char preview. Becomes `preview`, NEVER `body`. */
  snippet: string;
  /** The real body. text/html wins over text/plain, same as production. */
  bodyHtml?: string;
  bodyText?: string;
  /** Set instead of a body to simulate Gmail deferring a large body. */
  bodyAttachmentId?: string;
  /** The deferred body's download fails, so the body stays `not-downloaded` (complete-uat-ws07 D4). */
  bodyMissing?: boolean;
  /** Unix ms; defaults to now. */
  internalDate?: number;
  labelIds?: string[];
  messageIdHeader?: string;
  inReplyTo?: string | null;
  /** History id at which this message was added (for sourceHistory). */
  historyId?: number;
  attachments?: FixtureGmailAttachment[];
}

export const FIXTURE_SELF_EMAIL = 'fixture-user@gmail.com';
/** The second fixture mailbox (add-multiple-google-accounts): `fixture.client({ mailbox: 'work' })` reads it. */
export const FIXTURE_WORK_EMAIL = 'fixture-work@example.com';
export const FIXTURE_HISTORY_BASE = 7_442_000;

/** Messages on one list or history page unless `pageSize` is smaller. */
const MAX_PAGE_SIZE = 25;
/** What a part download writes when the part declares no bytes of its own. */
const STUB_PART_BYTES = '<p>Fixture attachment body</p>';

/** Six deterministic messages: 2 work-ish, 2 consumer, 1 automated, 1 threaded reply. */
export function defaultFixtureMessages(nowMs: number = Date.now()): FixtureGmailMessage[] {
  const m = (i: number): number => nowMs - i * 60_000;
  return [
    {
      id: 'fx000001',
      from: '"Anna Lopez" <anna@example.com>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Q3 launch sync',
      snippet: 'Can we move the Q3 launch sync to Thursday?',
      bodyHtml:
        '<div dir="ltr"><p>Can we move the Q3 launch sync to Thursday?</p>' +
        '<p>Two reasons:</p><ul><li>Design review runs long on Wednesday.</li>' +
        '<li>Priya is out until Thursday morning.</li></ul>' +
        '<p>If that does not work I can do Friday 9am instead.</p><p>— Anna</p></div>',
      internalDate: m(1),
      historyId: FIXTURE_HISTORY_BASE + 10,
    },
    {
      id: 'fx000002',
      threadId: 'fx000001',
      from: `Me <${FIXTURE_SELF_EMAIL}>`,
      to: 'anna@example.com',
      subject: 'Re: Q3 launch sync',
      snippet: 'Thursday works &#39;great&#39;.',
      bodyText: "Thursday works 'great'.\n\nI'll move the invite and re-send.\n",
      internalDate: m(2),
      historyId: FIXTURE_HISTORY_BASE + 20,
    },
    {
      id: 'fx000003',
      from: '"Bob Chen" <bob@icloud.com>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Lunch?',
      snippet: 'Ramen on Friday?',
      bodyHtml: '<p>Ramen on Friday? There is a new place near the office.</p>',
      internalDate: m(3),
      historyId: FIXTURE_HISTORY_BASE + 30,
    },
    {
      id: 'fx000004',
      from: 'Google <no-reply@accounts.google.com>',
      to: FIXTURE_SELF_EMAIL,
      subject: 'Security alert',
      snippet: 'A new sign-in on macOS',
      // Gmail defers big marketing bodies behind an attachmentId.
      bodyAttachmentId: 'ANGjdJ_fixture_large_body',
      internalDate: m(4),
      historyId: FIXTURE_HISTORY_BASE + 40,
    },
    {
      id: 'fx000005',
      from: '"Carol Diaz" <carol@partner.example>',
      to: `${FIXTURE_SELF_EMAIL}, anna@example.com`,
      cc: 'bob@icloud.com',
      subject: 'Contract draft',
      snippet: 'Attached the redlines.',
      bodyHtml: '<p>Attached the redlines. Section 4 is the only one I changed.</p>',
      internalDate: m(5),
      historyId: FIXTURE_HISTORY_BASE + 50,
    },
    // No subject, no snippet, no body at all → 'source-empty'.
    {
      id: 'fx000006',
      from: 'dave@gmail.com',
      to: FIXTURE_SELF_EMAIL,
      subject: '',
      snippet: '',
      internalDate: m(6),
      historyId: FIXTURE_HISTORY_BASE + 60,
    },
  ];
}

interface DeclaredMediaMessage {
  id: string;
  subject: string;
  minutes: number;
  bodyHtml?: string;
  bodyMissing?: boolean;
  attachments: Array<{ file: string | null; filename: string; mime: string; outcome: string }>;
}

/**
 * The media corpus (complete-uat-ws07 D2) of the first mailbox, as `src/connectors/testing/media/acquisition.json`
 * declares it: decodable files with their exact bytes, two same-name pairs with unequal bytes, inert files, corrupt
 * files and a part the source cannot supply.
 */
export function mediaFixtureMessages(
  nowMs: number = Date.now(),
  root: string = join(import.meta.dirname, '..', 'testing', 'media'),
): FixtureGmailMessage[] {
  const declared = (
    JSON.parse(readFileSync(join(root, 'acquisition.json'), 'utf8')) as {
      gmail: { user: DeclaredMediaMessage[] };
    }
  ).gmail.user;
  return declared.map((m, i) => ({
    id: m.id,
    from: '"Fixture Media" <media@fixture.example>',
    to: FIXTURE_SELF_EMAIL,
    subject: m.subject,
    snippet: `${m.subject}: owned synthetic files.`,
    ...(m.bodyMissing
      ? { bodyAttachmentId: `${m.id}-body`, bodyMissing: true }
      : m.bodyHtml !== undefined
        ? { bodyHtml: m.bodyHtml }
        : { bodyText: `${m.subject}: owned synthetic files.\n` }),
    internalDate: nowMs - m.minutes * 60_000,
    historyId: FIXTURE_HISTORY_BASE + 200 + i,
    labelIds: ['INBOX'],
    attachments: m.attachments.map((a, n) => {
      const bytes = a.file === null ? null : readFileSync(join(root, a.file));
      return {
        attachmentId: `${m.id}-file-${n}`,
        filename: a.filename,
        mimeType: a.mime,
        size: bytes?.length ?? 1024,
        ...(bytes ? { dataBase64: bytes.toString('base64') } : { missing: true }),
      };
    }),
  }));
}

/** The second mailbox: one message, copying the user's other (fixture) account. */
function defaultFixtureWorkMessages(nowMs: number): FixtureGmailMessage[] {
  return [
    {
      id: 'fw000001',
      from: '"Priya Shah" <priya@example.com>',
      to: FIXTURE_WORK_EMAIL,
      cc: FIXTURE_SELF_EMAIL,
      subject: 'Roadmap review',
      snippet: 'Roadmap review moved to Monday.',
      bodyText: 'Roadmap review moved to Monday.\nBring the Q4 numbers.\n',
      internalDate: nowMs - 90_000,
      historyId: FIXTURE_HISTORY_BASE + 30,
    },
  ];
}

export interface GmailFixtureOptions {
  /** The first mailbox's messages; default `defaultFixtureMessages`. */
  messages?: FixtureGmailMessage[];
  /** The second mailbox's messages; default one message to `FIXTURE_WORK_EMAIL`. */
  workMessages?: FixtureGmailMessage[];
  /** Messages on one list or history page; at most 25. */
  pageSize?: number;
  /** `fx000001` carries two more files, both named `report.pdf`. */
  attachmentFixtures?: boolean;
  nowMs?: () => number;
}

export interface GmailFixtureClientOptions {
  /** The mailbox the client reads; default 'user' (`FIXTURE_SELF_EMAIL`). */
  mailbox?: 'user' | 'work';
  /** The client's `concurrency`; default 1, as the browser client. */
  concurrency?: number;
  /** Called before each client call. It throws to refuse the call, as `gmailReadGate` does for a held account. */
  beforeRequest?: () => void;
}

/** One client call that `beforeRequest` let through: the method and its arguments, without the signal. */
export interface GmailFixtureCall {
  method: Exclude<keyof GmailSourceClient, 'concurrency'>;
  args: unknown[];
}

export interface GmailFixture {
  client(opts?: GmailFixtureClientOptions): GmailSourceClient;
  /** Every call of every client of this fixture, in order. */
  calls: GmailFixtureCall[];
  /** The first mailbox's messages. A test changes the mailbox by changing this array or its messages. */
  messages: FixtureGmailMessage[];
}

export function createGmailFixture(opts: GmailFixtureOptions = {}): GmailFixture {
  const nowMs = opts.nowMs ?? Date.now;
  const mailboxes = {
    user: { self: FIXTURE_SELF_EMAIL, messages: opts.messages ?? defaultFixtureMessages(nowMs()) },
    work: { self: FIXTURE_WORK_EMAIL, messages: opts.workMessages ?? defaultFixtureWorkMessages(nowMs()) },
  };
  const pageSize = Math.min(opts.pageSize ?? MAX_PAGE_SIZE, MAX_PAGE_SIZE);
  const calls: GmailFixtureCall[] = [];

  /** The lossless Users.Messages.Get resource, format=full. */
  const toApi = (m: FixtureGmailMessage): GmailMessage => {
    const parts = [];
    if (m.bodyText !== undefined)
      parts.push({
        mimeType: 'text/plain',
        filename: '',
        body: { data: encodeBase64Url(m.bodyText), size: m.bodyText.length },
      });
    if (m.bodyHtml !== undefined)
      parts.push({
        mimeType: 'text/html',
        filename: '',
        body: { data: encodeBase64Url(m.bodyHtml), size: m.bodyHtml.length },
      });
    if (m.bodyAttachmentId !== undefined)
      parts.push({
        mimeType: 'text/html',
        filename: '',
        body: { attachmentId: m.bodyAttachmentId, size: Buffer.byteLength(STUB_PART_BYTES) },
      });
    if (opts.attachmentFixtures && m.id === 'fx000001')
      for (const attachmentId of ['file-one', 'file-two'])
        parts.push({
          mimeType: 'application/pdf',
          filename: 'report.pdf',
          body: { attachmentId, size: Buffer.byteLength(STUB_PART_BYTES) },
        });
    for (const a of m.attachments ?? [])
      parts.push({ mimeType: a.mimeType, filename: a.filename, body: { attachmentId: a.attachmentId, size: a.size } });
    const date = m.internalDate ?? nowMs();
    return {
      id: m.id,
      threadId: m.threadId ?? m.id,
      labelIds: m.labelIds ?? ['INBOX'],
      snippet: m.snippet,
      historyId: String(m.historyId ?? FIXTURE_HISTORY_BASE),
      internalDate: String(date),
      sizeEstimate: 1234,
      payload: {
        partId: '',
        mimeType: 'multipart/alternative',
        headers: [
          { name: 'Date', value: new Date(date).toUTCString() },
          { name: 'Message-ID', value: m.messageIdHeader ?? `<${m.id}@fixture.example>` },
          { name: 'Subject', value: m.subject },
          { name: 'From', value: m.from },
          ...(m.inReplyTo
            ? [
                { name: 'In-Reply-To', value: m.inReplyTo },
                { name: 'References', value: m.inReplyTo },
              ]
            : []),
          ...(m.to ? [{ name: 'To', value: m.to }] : []),
          ...(m.cc ? [{ name: 'Cc', value: m.cc }] : []),
          ...(m.bcc ? [{ name: 'Bcc', value: m.bcc }] : []),
        ],
        parts: parts.map((p, i) => ({ ...p, partId: String(i) })),
      },
    };
  };

  /** One page of `items` from the offset the page token holds. */
  const page = <T>(items: T[], pageToken: string | undefined): { items: T[]; nextPageToken?: string } => {
    const offset = Number(pageToken ?? 0);
    const next = offset + pageSize;
    return { items: items.slice(offset, next), ...(next < items.length ? { nextPageToken: String(next) } : {}) };
  };

  return {
    calls,
    messages: mailboxes.user.messages,
    client(clientOpts = {}) {
      const box = mailboxes[clientOpts.mailbox ?? 'user'];
      /** The mailbox's current history id: never lower than one it handed out. */
      const historyId = (): number => Math.max(FIXTURE_HISTORY_BASE, ...box.messages.map((m) => m.historyId ?? 0));
      const find = (id: string): FixtureGmailMessage => {
        const found = box.messages.find((m) => m.id === id);
        if (!found) throw new GmailSourceAbsentError();
        return found;
      };
      const call = (method: GmailFixtureCall['method'], ...args: unknown[]): void => {
        clientOpts.beforeRequest?.();
        calls.push({ method, args });
      };
      return {
        concurrency: clientOpts.concurrency ?? 1,
        async getProfile() {
          call('getProfile');
          return {
            emailAddress: box.self,
            messagesTotal: box.messages.length,
            threadsTotal: box.messages.length,
            historyId: String(historyId()),
          };
        },
        async listSourceMessages(q, pageToken) {
          call('listSourceMessages', q, pageToken);
          const newest = [...box.messages].sort((a, b) => (b.internalDate ?? 0) - (a.internalDate ?? 0));
          const { items, nextPageToken } = page(newest, pageToken);
          return { ids: items.map((m) => m.id), ...(nextPageToken ? { nextPageToken } : {}) };
        },
        async getSourceMessage(id) {
          call('getSourceMessage', id);
          return validateGmailResource(toApi(find(id)), id);
        },
        async sourceHistory(startHistoryId, pageToken) {
          call('sourceHistory', startHistoryId, pageToken);
          const start = Number(startHistoryId);
          if (!Number.isFinite(start) || start < FIXTURE_HISTORY_BASE) throw new GmailHistoryExpiredError();
          const added = box.messages
            .filter((m) => (m.historyId ?? 0) > start)
            .sort((a, b) => (a.historyId ?? 0) - (b.historyId ?? 0));
          const { items, nextPageToken } = page(added, pageToken);
          return {
            ids: items.map((m) => m.id),
            historyId: String(historyId()),
            ...(nextPageToken ? { nextPageToken } : {}),
          };
        },
        async downloadSourceAttachment(messageId, attachmentId, path, signal) {
          call('downloadSourceAttachment', messageId, attachmentId, path);
          signal?.throwIfAborted();
          const message = find(messageId);
          const part = toApi(message).payload?.parts?.find((p) => p.body?.attachmentId === attachmentId);
          const declared = message.attachments?.find((a) => a.attachmentId === attachmentId);
          const missing =
            declared?.missing === true || (message.bodyMissing === true && attachmentId === message.bodyAttachmentId);
          requireSource(part !== undefined && !missing, 'attachment-unavailable');
          const bytes = declared?.dataBase64
            ? Buffer.from(declared.dataBase64, 'base64')
            : Buffer.from(STUB_PART_BYTES);
          await writeFile(path, bytes, { mode: 0o600, flag: 'wx', ...(signal ? { signal } : {}) });
        },
        async readMutedThreadPage(after, signal) {
          call('readMutedThreadPage', after);
          signal?.throwIfAborted();
          return { threadIds: [], nextPageToken: null, complete: true };
        },
      };
    },
  };
}
