/**
 * Gmail acquisition through the account's signed-in Gmail page (add-browser-session-sources D5, D5a, D7, D8).
 *
 * The client loads the Gmail web app in the account's page, observes the app's own sync call, and calls the same
 * endpoint again from inside the page for its searches and message details. It downloads each message as the raw
 * RFC 822 text that Gmail offers, and builds the Gmail resource from it, so the existing validator, MIME parser and
 * mapper read it unchanged. Header values and cookies stay in the page (`observe.ts`).
 *
 * Read only: every request is checked against `GMAIL_READ_CALLS` before it starts. The client never opens a message
 * view, never calls the sync call that changes state, and has no write method, so an import cannot mark mail as
 * read, label, move, draft or send. A signed-out page or an authentication refusal throws
 * `BrowserSignInNeededError`; a response of another form throws `BrowserNeedsUpdateError`.
 */
import { writeFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { failureScope } from '../../../shared/web/sourceFailureCodes';
import { requireSource, SourceContractError } from '../../../source/contract';
import { SourceItemError } from '../../../source/itemErrors';
import { GmailHistoryExpiredError } from '../errors';
import {
  GmailSourceAbsentError,
  type GmailListFault,
  type GmailProfile,
  type GmailSourceClient,
  type MutedThreadPage,
} from '../source-client';
import { validateGmailResource, type GmailSourceMessage } from '../source-mapper';
import { parseRawGmailMessage, rawPartBytes } from './rawMessage';
import { createGmailAppSession } from './app';
import {
  GMAIL_SYNC,
  parseSyncListItems,
  parseSyncThreadDetails,
  syncThreadIdOfHex,
  type GmailMessageMeta,
} from './shapes';

/** One kind of request that Gmail acquisition may make. Nothing else is reachable. */
export interface GmailReadCall {
  name: string;
  method: 'GET' | 'POST';
  path: RegExp;
  query?(query: URLSearchParams): boolean;
}

/** The only calls the Gmail browser client makes. None of them changes state at Google. */
export const GMAIL_READ_CALLS: readonly GmailReadCall[] = Object.freeze([
  // The web app page, also as `/mail/u/?authuser=<address>` and as the root that sends a visitor there. No message
  // view and no action.
  {
    name: 'gmail.app',
    method: 'GET',
    path: /^\/(mail\/u\/(\d+\/)?)?$/,
    query: (q) => !q.has('view') && !q.has('act') && !q.has('th'),
  },
  // The raw message download: the original message as a file, which marks nothing as read.
  {
    name: 'gmail.raw',
    method: 'GET',
    path: /^\/mail\/u\/\d+\/$/,
    query: (q) => q.get('view') === 'att' && q.get('disp') === 'comp' && q.get('attid') === '0' && q.has('th'),
  },
  // The thread list of a search.
  { name: 'gmail.list', method: 'POST', path: /^\/sync\/u\/\d+\/i\/bv$/ },
  // The details of messages by id.
  { name: 'gmail.detail', method: 'POST', path: /^\/sync\/u\/\d+\/i\/fd$/ },
]);

/** True when `method` and `pathWithQuery` are one of `GMAIL_READ_CALLS`. */
export function isGmailReadCall(method: string, pathWithQuery: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://gmail.invalid');
  } catch {
    return false;
  }
  return GMAIL_READ_CALLS.some(
    (call) =>
      call.method === method.toUpperCase() &&
      call.path.test(url.pathname) &&
      (call.query ? call.query(url.searchParams) : true),
  );
}

/** Throws before any request that is not one of `GMAIL_READ_CALLS`. */
export function assertGmailReadCall(method: string, pathWithQuery: string): void {
  if (!isGmailReadCall(method, pathWithQuery)) throw new Error('gmail-call-not-allowed');
}

export interface GmailBrowserClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The client opens that account's mailbox through Google's `authuser`. */
  account?: string;
  now?: () => number;
  /** How long to wait for the web app's first sync call. Default 30 s. */
  observeTimeoutMs?: number;
  /** Threads on 1 list page. Default `GMAIL_SYNC.pageSize`; fixture tests use a small page to walk several pages. */
  pageSize?: number;
  /**
   * Called before each request starts. It throws to end the run before the request, as the compose hold of an
   * account does (add-gmail-compose D10, `gmailReadGate`).
   */
  beforeRequest?: () => void;
}

const META_CACHE_LIMIT = 5_000;
const GMAIL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** The date search of an incremental read starts this long before the last watermark. */
const HISTORY_OVERLAP_S = 3_600;
/** A browser history id is a time in milliseconds; a smaller number is a Gmail history id of the gog path. */
const BROWSER_HISTORY_EPOCH_MS = 1_000_000_000_000;
/** A list page token: the page number, and the cursor of the `sections` form as base64url (`search`). */
const PAGE_TOKEN_RE = /^([1-9]\d{0,4})(?:\.([A-Za-z0-9_-]{1,8192}))?$/;
const MAX_PAGE_NUMBER = 99_999;

/** The Message-ID of a raw message without its angle brackets, when it can go into a search; else null. */
function messageIdOf(raw: Buffer): string | null {
  const end = raw.indexOf('\r\n\r\n');
  const head = raw.subarray(0, end < 0 ? Math.min(raw.length, 65_536) : end).toString('latin1');
  const value = /^Message-ID:[ \t]*(?:\r?\n[ \t]+)?<?([^\s<>"]{1,900})>?[ \t]*$/im.exec(head)?.[1];
  return value && /^[^\s()"]+@[^\s()"]+$/.test(value) ? value : null;
}

export function createGmailBrowserClient(page: Page, o: GmailBrowserClientOptions): GmailSourceClient {
  const now = o.now ?? Date.now;
  const pageSize = o.pageSize ?? GMAIL_SYNC.pageSize;
  const meta = new Map<string, GmailMessageMeta>();

  const remember = (m: GmailMessageMeta): void => {
    if (meta.size >= META_CACHE_LIMIT) meta.clear();
    meta.set(m.id, m);
  };

  const app = createGmailAppSession(page, {
    origins: o.origins,
    pacer: o.pacer,
    signal: o.signal,
    ...(o.account ? { account: o.account } : {}),
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    assertCall: (method, path) => assertGmailReadCall(method, path),
    what: 'source-read',
  });
  const open = app.open;
  const rawMessage = app.raw;

  async function threadDetails(id: string, syncId: string, kind: 'thread' | 'message') {
    const response = await app.threads([syncId]);
    try {
      return parseSyncThreadDetails(response, () => id);
    } catch (error) {
      if (error instanceof BrowserNeedsUpdateError && error.where === 'gmail.detail')
        throw new SourceItemError('gmail-message-unreadable', kind, id);
      throw error;
    }
  }

  /**
   * The facts of a message that this client did not list. A search for the raw message's Message-ID gives the same
   * facts as a list. Without a Message-ID, the detail call of the thread that the message started gives them without
   * the snippet. A message that neither returns is absent, which is no proof of deletion (D5a).
   */
  async function messageMeta(id: string, raw: Buffer): Promise<GmailMessageMeta> {
    const known = meta.get(id);
    if (known) return known;
    const header = messageIdOf(raw);
    if (header !== null) {
      const found = await search(`in:anywhere rfc822msgid:${header}`, undefined);
      // Gmail lists the message, but its list entry has another form: a fault of this message, not its absence.
      if (!meta.has(id) && found.bad.includes(id)) throw new SourceItemError('gmail-message-unreadable', 'message', id);
    } else {
      const syncThreadId = syncThreadIdOfHex(id);
      if (syncThreadId !== null)
        for (const thread of await threadDetails(id, syncThreadId, 'message'))
          for (const m of thread.messages) remember(m);
    }
    const found = meta.get(id);
    if (!found) throw new GmailSourceAbsentError();
    return found;
  }

  /**
   * One page of a search: the message ids, the thread ids and the next page token. A page token is the next page
   * number, and for the `sections` form of the list answer also the cursor that the previous page gave
   * (`<page number>.<cursor as base64url>`, `GMAIL_SYNC`). In the `top` form a page starts at page number × page
   * size, and a full page means that a next page can follow. In the `sections` form the answer says whether a next
   * page follows.
   */
  async function search(
    q: string,
    pageToken: string | undefined,
  ): Promise<{
    ids: string[];
    threadIds: string[];
    nextPageToken?: string;
    bad: GmailListFault[];
    badThreads: GmailListFault[];
  }> {
    const token = pageToken === undefined ? null : PAGE_TOKEN_RE.exec(pageToken);
    if (pageToken !== undefined && token === null) throw new BrowserNeedsUpdateError('gmail.list');
    const pageNumber = token ? Number(token[1]) : 0;
    const cursor = token?.[2] === undefined ? undefined : Buffer.from(token[2], 'base64url').toString('utf8');
    const answer = parseSyncListItems(await app.search(q, pageNumber, pageSize, cursor), {
      cursorSent: cursor !== undefined,
    });
    const { threads } = answer;
    // An entry with no id is given by the digest of its stable fields, so that its key is the same at each read.
    const fault = (entry: (typeof answer.bad)[number]): GmailListFault => entry.key ?? { digest: entry.digest };
    const bad = answer.bad.filter((entry) => entry.kind === 'message').map(fault);
    const badThreads = answer.bad.filter((entry) => entry.kind === 'thread').map(fault);
    // The `sections` form keeps its own page size. The count of a page holds its bad entries too.
    if (answer.form === 'top' && answer.size > pageSize) throw new BrowserNeedsUpdateError('gmail.list');
    const ids: string[] = [];
    const threadIds: string[] = [];
    for (const thread of threads) {
      const threadId = thread.messages[0]!.threadId;
      if (!threadIds.includes(threadId)) threadIds.push(threadId);
      for (const m of thread.messages) {
        remember(m);
        if (!ids.includes(m.id)) ids.push(m.id);
      }
    }
    if (answer.form === 'top') {
      const full = answer.size === pageSize;
      return { ids, threadIds, bad, badThreads, ...(full ? { nextPageToken: String(pageNumber + 1) } : {}) };
    }
    if (!answer.more || answer.size === 0) return { ids, threadIds, bad, badThreads };
    // A next page without a cursor cannot be read: a short walk must not look complete.
    if (answer.cursor === null || pageNumber + 1 > MAX_PAGE_NUMBER) throw new BrowserNeedsUpdateError('gmail.list');
    const next = `${pageNumber + 1}.${Buffer.from(answer.cursor, 'utf8').toString('base64url')}`;
    return { ids, threadIds, bad, badThreads, nextPageToken: next };
  }

  /** The bad entries of a page, when it has some: the connector sets their messages and threads aside. */
  const badOf = (page: {
    bad: GmailListFault[];
    badThreads: GmailListFault[];
  }): { bad?: GmailListFault[]; badThreads?: GmailListFault[] } => ({
    ...(page.bad.length > 0 ? { bad: page.bad } : {}),
    ...(page.badThreads.length > 0 ? { badThreads: page.badThreads } : {}),
  });

  return {
    concurrency: 1,
    async getProfile(): Promise<GmailProfile> {
      const app = await open();
      return { emailAddress: app.email, historyId: String(Math.floor(now())) };
    },
    listSourceMessages: (q, pageToken) =>
      search(q, pageToken).then((page) => ({
        ids: page.ids,
        ...(page.nextPageToken ? { nextPageToken: page.nextPageToken } : {}),
        ...badOf(page),
      })),
    /**
     * Every message of 1 thread, from the detail call of the thread (review M3). The facts of each message are kept,
     * so that the read of each message needs no other lookup. An answer of another form is a fault of this thread.
     */
    async listSourceThread(threadId): Promise<{ ids: string[] }> {
      const syncThreadId = GMAIL_ID_RE.test(threadId) ? syncThreadIdOfHex(threadId) : null;
      if (syncThreadId === null) throw new SourceItemError('gmail-message-unreadable', 'thread', threadId);
      const threads = await threadDetails(threadId, syncThreadId, 'thread');
      const ids: string[] = [];
      for (const thread of threads)
        for (const m of thread.messages) {
          remember(m);
          if (!ids.includes(m.id)) ids.push(m.id);
        }
      return { ids };
    },
    async getSourceMessage(id, refreshLabels = false): Promise<GmailSourceMessage> {
      requireSource(GMAIL_ID_RE.test(id), 'invalid-gmail-id');
      if (refreshLabels) meta.delete(id);
      const raw = await rawMessage(id);
      const facts = await messageMeta(id, raw);
      try {
        return validateGmailResource(parseRawGmailMessage(raw, facts), id);
      } catch (error) {
        // The raw message of this 1 message is not a message Brief can read (`gmail-raw-not-a-message`, a MIME tree
        // that is too deep): the message is set aside with its own item code, or as unreadable.
        if (error instanceof SourceContractError)
          throw new SourceItemError(
            failureScope(error.code) === 'item' ? error.code : 'gmail-message-unreadable',
            'message',
            id,
          );
        throw error;
      }
    },
    /**
     * The changes since `startHistoryId`, from the date search (D5a): the messages received since that time, with an
     * overlap. It returns no deletion entry; task 15.2 proves Gmail's own sync cursor first. The history id is the
     * time in milliseconds when the first page was read, carried in the page token, so every page of one walk ends at
     * the same watermark. A history id of the gog path is no time: the connector then walks the window again.
     */
    async sourceHistory(startHistoryId, pageToken) {
      const start = Number(startHistoryId);
      if (!/^\d{1,16}$/.test(startHistoryId) || start < BROWSER_HISTORY_EPOCH_MS) throw new GmailHistoryExpiredError();
      let watermark = String(Math.floor(now()));
      let listToken: string | undefined;
      if (pageToken !== undefined) {
        const m = /^(\d{1,16})\.(.+)$/.exec(pageToken);
        if (!m) throw new GmailHistoryExpiredError();
        watermark = m[1]!;
        listToken = m[2]!;
      }
      const after = Math.max(0, Math.floor(start / 1000) - HISTORY_OVERLAP_S);
      const page = await search(`after:${after} -in:spam -in:trash`, listToken);
      return {
        ids: page.ids,
        historyId: watermark,
        ...(page.nextPageToken ? { nextPageToken: `${watermark}.${page.nextPageToken}` } : {}),
        ...badOf(page),
      };
    },
    /**
     * Writes the bytes of one attachment to `path`. The bytes come from the raw message in the account's page (D5),
     * from the part that the attachment id names. An attachment id that names no part of the raw message (an id of
     * the gog path) fails this job only; the file job keeps it retryable.
     */
    async downloadSourceAttachment(messageId, attachmentId, path, signal) {
      requireSource(
        GMAIL_ID_RE.test(messageId) && /^[A-Za-z0-9_-]{1,256}$/.test(attachmentId) && isAbsolute(path),
        'invalid-gmail-attachment',
      );
      signal?.throwIfAborted();
      const raw = await rawMessage(messageId, 'attachment');
      let bytes: Buffer | null;
      try {
        bytes = rawPartBytes(raw, attachmentId);
      } catch (error) {
        if (error instanceof SourceContractError) throw new BrowserNeedsUpdateError('gmail.raw');
        throw error;
      }
      requireSource(bytes !== null, 'attachment-unavailable');
      signal?.throwIfAborted();
      await writeFile(path, bytes, { mode: 0o600, flag: 'wx', ...(signal ? { signal } : {}) });
    },
    /** The muted threads, from the same page: a search for `is:muted`, ids only. */
    async readMutedThreadPage(after, signal): Promise<MutedThreadPage> {
      signal?.throwIfAborted();
      const page = await search('is:muted', after ?? undefined);
      // A mute page with an entry of another form may miss a thread: the held mute facts stay as they are.
      if (page.bad.length > 0 || page.badThreads.length > 0) throw new BrowserNeedsUpdateError('gmail.list');
      return {
        threadIds: page.threadIds,
        nextPageToken: page.nextPageToken ?? null,
        complete: page.nextPageToken === undefined,
      };
    },
  };
}
