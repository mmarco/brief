/**
 * The Teams history client (import-full-teams-history, design decision 8). A warm Teams page sends no chat-service
 * request, and the client's dedicated workers cannot be observed on the real client. After a cold load the page
 * itself sends `GET /api/chatsvc/<region>/v1/users/ME/properties`. So the client:
 *
 * 1. leaves the Teams document (`about:blank`) and clears the IndexedDB, the Cache Storage and the service worker of
 *    the Teams origin in Brief's browser profile (`clearTeamsClientStores`). Cookies and local storage stay;
 * 2. arms the page observer with a retention for the properties request, before the Teams document loads;
 * 3. runs the caller's load step, which loads the Teams client cold and opens the self-chat (`openSelfChat`: a cold
 *    page sends its chat-service request only after the self-chat opens, task 1.20), and observes the page's
 *    properties request;
 * 4. repeats that request in the page with a changed path and query only (`callInPage`): the messages path of a
 *    conversation with `HISTORY_QUERY`, or the path and query of an answer's `_metadata.backwardLink`.
 *
 * Every repeat passes `guardHistoryRead` first. The client has no write, no interface step and no read-marker call;
 * the self-chat step of the caller's load is the one interface step of a history pass.
 * Header values, cookies and tokens stay in the page: no return value, error message or log line of this module holds
 * one.
 */
import {
  callInPage,
  ensureObserver,
  InPageCallTimeoutError,
  ObservedRequestGoneError,
  observeRequest,
  RequestNotObservedError,
  type ObservedRequest,
  type RequestChange,
  type RequestMatch,
} from '../../../shared/node/browser-session/observe';
import type { Page } from '../../../shared/node/browser-session/attach';
import { pacedRequest, type Pacer } from '../../../shared/node/browser-session/pacing';
import { PROVIDER_ORIGINS } from '../../../shared/node/browser-session/providerOrigins';
import { parseTeamsPage } from '../pages';

const TEAMS_ORIGIN = PROVIDER_ORIGINS.microsoft.app.teams ?? 'https://teams.cloud.microsoft';

// ---------------------------------------------------------------------------------------------------------------------
// Addresses and the guard

/** The messages path of 1 conversation. 1: the user root with the region, 2: the region, 3: the conversation segment. */
export const HISTORY_PATH = /^(\/api\/chatsvc\/([a-z0-9-]+)\/v1\/users\/me\/conversations\/)([^/]+)(\/messages)$/i;
/**
 * A request of the Teams chat service under the user root: the user properties
 * (`/api/chatsvc/<region>/v1/users/ME/properties`), or 1 conversation (`…/users/ME/conversations/<id>`, with or without a
 * further path). 1: the user root with the region, 2: the region, 3: the conversation segment (none for the
 * properties), 4: the rest of a conversation path.
 */
export const CHAT_SERVICE_PATH =
  /^(\/api\/chatsvc\/([a-z0-9-]+)\/v1\/users\/me\/)(?:properties|conversations\/([^/]+)(\/.*)?)$/i;
/** Query parameters that hold a page position of the observed conversation. They do not apply to another one. */
const POSITION_PARAM = /sync|cursor|continuation|token|state/i;

/** What the client observes: the page's own `GET …/users/ME/properties`, which a cold load sends (decision 8). */
export const TEAMS_PROPERTIES_MATCH = {
  method: 'GET',
  pathPattern: '^/api/chatsvc/[a-z0-9-]+/v1/users/me/properties$',
} as const satisfies RequestMatch;

/**
 * The query of a first-page history read: the Teams client's own first-page query (cold census, 15 December 2026).
 * The service honours `pageSize` (5 gave 5, 2026-12-15); a page of 200 is assumed.
 */
export const HISTORY_QUERY: Readonly<Record<string, string>> = Object.freeze({
  view: 'msnp24Equivalent|supportsMessageProperties',
  pageSize: '200',
  startTime: '1',
});

/**
 * The first-page request of `conversation`. From a history request of the client: its path changed and its page
 * position removed (`kind: 'messages'`). From a conversation lookup or the user properties: the path changed to the
 * messages path of the same user root, and the whole query replaced by `HISTORY_QUERY` (`kind: 'lookup'` or
 * `'properties'`). Throws `not-a-history-read` for any other address.
 */
export function historyRequestChange(
  observedUrl: string,
  conversation: string,
): { change: RequestChange; removed: string[]; kind: 'messages' | 'lookup' | 'properties' } {
  const url = new URL(observedUrl);
  const m = CHAT_SERVICE_PATH.exec(url.pathname);
  if (!m) throw new Error('not-a-history-read');
  let segment = encodeURIComponent(conversation);
  // Keep the client's own encoding of the conversation segment.
  if (m[3] !== undefined && !/%3A/i.test(m[3])) segment = segment.replace(/%3A/gi, ':').replace(/%40/gi, '@');
  const kind = m[3] === undefined ? 'properties' : /^\/messages$/i.test(m[4] ?? '') ? 'messages' : 'lookup';
  const names = [...new Set(url.searchParams.keys())];
  const removed = (kind === 'messages' ? names.filter((name) => POSITION_PARAM.test(name)) : names).sort();
  const query: Record<string, string | null> = Object.fromEntries(removed.map((name) => [name, null]));
  if (kind !== 'messages') Object.assign(query, HISTORY_QUERY);
  return { change: { path: `${m[1]}conversations/${segment}/messages`, query }, removed, kind };
}

/**
 * The query names that an older-page link can carry: the names of the recorded `backwardLink` (cold page read,
 * 15 December 2026). A link with any other name is refused before it is requested and before it is saved.
 */
export const LINK_QUERY_NAMES: ReadonlySet<string> = new Set(['view', 'pageSize', 'startTime', 'syncState']);

/** The older-page request: the observed request with the path and the whole query of the link. */
export function linkRequestChange(observedUrl: string, link: URL): RequestChange {
  const query: Record<string, string | null> = {};
  for (const name of new URL(observedUrl).searchParams.keys()) query[name] = null;
  for (const [name, value] of link.searchParams) query[name] = value;
  return { path: link.pathname, query };
}

/** The address that the page calls for `change`, as `callInPage` builds it. */
export function changedUrl(observedUrl: string, change: RequestChange): string {
  const url = new URL(observedUrl);
  if (change.path) url.pathname = change.path;
  for (const [name, value] of Object.entries(change.query ?? {}))
    if (value === null) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  return url.href;
}

const ALLOWED_CHANGE: ReadonlySet<string> = new Set(['path', 'query']);

/** True for a request on `origin` under the chat-service root (`CHAT_SERVICE_PATH`). */
export function isChatServiceRequest(url: string, origin: string = TEAMS_ORIGIN): boolean {
  try {
    const parsed = new URL(url);
    return parsed.origin === origin && CHAT_SERVICE_PATH.test(parsed.pathname);
  } catch {
    return false;
  }
}

/**
 * Throws `not-a-history-read` unless the call is a GET of the Teams messages path: the observed request is a GET on
 * `origin` (the Teams origin) under the chat-service root, the change sets only the path and the query, and the target
 * is the messages path of a conversation under the same root, with the same region segment. No method, origin, header
 * or body change passes.
 */
export function guardHistoryRead(
  observed: Pick<ObservedRequest, 'url' | 'method'>,
  change: RequestChange,
  origin: string = TEAMS_ORIGIN,
): void {
  const refuse = (): never => {
    throw new Error('not-a-history-read');
  };
  if (observed.method.toUpperCase() !== 'GET') refuse();
  let url: URL;
  try {
    url = new URL(observed.url);
  } catch {
    return refuse();
  }
  if (url.origin !== origin) refuse();
  const root = CHAT_SERVICE_PATH.exec(url.pathname);
  if (!root) return refuse();
  for (const [key, value] of Object.entries(change)) if (value !== undefined && !ALLOWED_CHANGE.has(key)) refuse();
  const target = new URL(changedUrl(observed.url, change));
  if (target.origin !== origin) refuse();
  const messages = HISTORY_PATH.exec(target.pathname);
  if (!messages || messages[2]!.toLowerCase() !== root[2]!.toLowerCase()) refuse();
}

// ---------------------------------------------------------------------------------------------------------------------
// The cold load

/**
 * The client stores of the Teams origin that a cold load clears. Cookies and local storage are not in the list: the
 * sign-in (MSAL, `msal.*`) is in local storage (`src/main/browser-session/identity.ts`). No other origin changes.
 */
export const COLD_STORAGE_TYPES = ['indexeddb', 'cache_storage', 'service_workers'] as const;

/** What `clearTeamsClientStores` uses of a Playwright page. */
export interface ColdPage {
  context(): {
    newCDPSession(page: never): Promise<{
      send(method: string, params?: Record<string, unknown>): Promise<unknown>;
      detach(): Promise<void>;
    }>;
  };
}

/**
 * Clears `COLD_STORAGE_TYPES` of `origin` (an http or https origin, nothing more) in the browser profile of `page`
 * through `Storage.clearDataForOrigin`, and returns the types.
 */
export async function clearTeamsClientStores(page: ColdPage, origin: string): Promise<string[]> {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new Error('teams-cold-origin');
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.origin !== origin)
    throw new Error('teams-cold-origin');
  const cdp = await page.context().newCDPSession(page as never);
  try {
    await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: COLD_STORAGE_TYPES.join(',') });
  } finally {
    await cdp.detach().catch(() => undefined);
  }
  return [...COLD_STORAGE_TYPES];
}

// ---------------------------------------------------------------------------------------------------------------------
// The client

/**
 * The page sent no properties request within the observe time after the cold load, and Brief sent no history request.
 * Also thrown by a read after a new Teams document dropped the observed request: the pass ends there.
 */
export class TeamsHistoryNotObservedError extends Error {
  constructor() {
    super('teams-history-not-observed');
    this.name = 'TeamsHistoryNotObservedError';
  }
}

/** Why the client stopped reading a conversation for this run. The message is the reason only. */
export type TeamsHistoryStopReason = 'guard' | 'link' | 'status' | 'shape' | 'throttled' | 'timeout';

/** After this many consecutive 429 answers for 1 read, the client stops the conversation for the run. */
export const MAX_THROTTLED = 5;

/** The client stopped reading 1 conversation for this run. The caller keeps the conversation's checkpoint. */
export class TeamsHistoryStopError extends Error {
  constructor(readonly reason: TeamsHistoryStopReason) {
    super(`teams-history-stop:${reason}`);
    this.name = 'TeamsHistoryStopError';
  }
}

export type TeamsHistoryMessage = ReturnType<typeof parseTeamsPage>['messages'][number];

/** 1 history page of 1 conversation. */
export interface TeamsHistoryPage {
  kind: 'page';
  messages: TeamsHistoryMessage[];
  unsupported: number;
  /** The answer's `_metadata.backwardLink`: absent on the last page. Not yet checked against the guard. */
  older?: string;
}

/** Teams answered 403: access to the conversation is gone. The caller reports access loss and infers no deletion. */
export interface TeamsHistoryAccessDenied {
  kind: 'access-denied';
}

export type TeamsHistoryRead = TeamsHistoryPage | TeamsHistoryAccessDenied;

/**
 * 1 step of `pages`: a page, with `done` on the last step of the read, or the access-denied result, which ends the
 * read. `window`: the page holds a message at or before the window start. `origin`: the answer had no
 * `backwardLink`, so no older message exists.
 */
export type TeamsHistoryPageStep = (TeamsHistoryPage & { done?: 'window' | 'origin' }) | TeamsHistoryAccessDenied;

export interface TeamsHistoryClient {
  /** The client stores that the cold load cleared. */
  readonly cleared: readonly string[];
  /** Reads the newest page of `conversation`, or the page of its older-page link `older`. */
  read(conversation: string, older?: string): Promise<TeamsHistoryRead>;
  /**
   * Reads `conversation` from its newest page, or from the saved link `from`, back through `backwardLink` until a page
   * reaches `since` (milliseconds) or the first message. Throws `TeamsHistoryStopError` to stop the conversation.
   */
  pages(conversation: string, o: { since: number; from?: string }): AsyncGenerator<TeamsHistoryPageStep, void>;
}

export interface TeamsHistoryClientOptions {
  /** The Teams origin. */
  origin?: string;
  /** The tenant of the verified Teams member. An answer of another tenant stops the conversation. */
  tenant: string;
  /**
   * Loads the Teams client cold in the page: the caller's member page, identity check and self-chat step. It opens no
   * conversation other than the self-chat, and throws `TeamsHistoryNotObservedError` when the self-chat step clicked
   * nothing.
   */
  load: () => Promise<void>;
  /** The pace of the account (`accountPacer` with the Microsoft entry of `PACING`). */
  pacer: Pacer;
  signal: AbortSignal;
  /** How long to wait for the properties request after the load step. Default 60 s. */
  observeTimeoutMs?: number;
  /** The time limit of 1 in-page call. Default `IN_PAGE_CALL_TIMEOUT_MS`. */
  callTimeoutMs?: number;
}

/** The default wait for the properties request after the cold load starts. */
export const OBSERVE_TIMEOUT_MS = 60_000;

/**
 * The version of this read method. A stored read-safety proof of an older version is not valid: a changed read method
 * must prove itself again (design decision 4).
 */
export const TEAMS_HISTORY_READ_VERSION = 1;

/**
 * Clears the Teams client stores, loads the client cold through `o.load`, observes the page's properties request and
 * returns a client that reads history through it. Throws `TeamsHistoryNotObservedError` when no properties request
 * comes in time; then it sent nothing.
 */
export async function openTeamsHistoryClient(page: Page, o: TeamsHistoryClientOptions): Promise<TeamsHistoryClient> {
  const origin = o.origin ?? TEAMS_ORIGIN;
  o.signal.throwIfAborted();
  // No Teams document may hold the stores open while they are cleared.
  await page.goto('about:blank', { waitUntil: 'commit' });
  const cleared = await clearTeamsClientStores(page, origin);
  // Armed before the Teams document loads, so that the early properties request stays in the page store.
  await ensureObserver(page, { retain: TEAMS_PROPERTIES_MATCH });
  let observed: ObservedRequest;
  try {
    observed = await observeRequest(
      page,
      { ...TEAMS_PROPERTIES_MATCH, timeoutMs: o.observeTimeoutMs ?? OBSERVE_TIMEOUT_MS },
      o.load,
      o.signal,
    );
  } catch (error) {
    if (error instanceof RequestNotObservedError) throw new TeamsHistoryNotObservedError();
    throw error;
  }
  if (!isChatServiceRequest(observed.url, origin)) throw new TeamsHistoryNotObservedError();

  const call = async (change: RequestChange) => {
    try {
      guardHistoryRead(observed, change, origin);
    } catch {
      throw new TeamsHistoryStopError('guard');
    }
    using _request = await pacedRequest(o.pacer, o.signal);
    try {
      const answer = await callInPage(page, observed, change, {
        signal: o.signal,
        ...(o.callTimeoutMs ? { timeoutMs: o.callTimeoutMs } : {}),
      });
      if (answer.status === 429) o.pacer.throttled(answer.retryAfterMs);
      return answer;
    } catch (error) {
      // 1 call without an answer stops its conversation; the others can still answer.
      if (error instanceof InPageCallTimeoutError && !o.signal.aborted) throw new TeamsHistoryStopError('timeout');
      // A new Teams document dropped the observed request. A warm page does not send it again (task 1.20), so the
      // pass ends: only a new cold load can observe it.
      if (error instanceof ObservedRequestGoneError) throw new TeamsHistoryNotObservedError();
      throw error;
    }
  };

  /**
   * The request of an older-page link of `conversation`: the link must be on the Teams origin, name the messages path
   * of `conversation`, and pass the guard. Throws `TeamsHistoryStopError('link')` otherwise; then nothing is sent.
   */
  const linkChange = (conversation: string, link: string): RequestChange => {
    const refuse = (): never => {
      throw new TeamsHistoryStopError('link');
    };
    let url: URL;
    try {
      url = new URL(link);
    } catch {
      return refuse();
    }
    if (url.origin !== origin) refuse();
    const segment = HISTORY_PATH.exec(url.pathname)?.[3];
    let named: string | null = null;
    try {
      named = segment === undefined ? null : decodeURIComponent(segment);
    } catch {
      named = null;
    }
    if (named !== conversation) refuse();
    for (const name of url.searchParams.keys()) if (!LINK_QUERY_NAMES.has(name)) refuse();
    const change = linkRequestChange(observed.url, url);
    try {
      guardHistoryRead(observed, change, origin);
    } catch {
      refuse();
    }
    return change;
  };

  const read = async (conversation: string, older?: string): Promise<TeamsHistoryRead> => {
    const change =
      older === undefined ? historyRequestChange(observed.url, conversation).change : linkChange(conversation, older);
    let response = await call(change);
    // A rate limit: the pacer waits the time that Teams names (or its own longer backoff) before the same read again.
    for (let throttled = 1; response.status === 429; throttled++) {
      if (throttled >= MAX_THROTTLED) throw new TeamsHistoryStopError('throttled');
      response = await call(change);
    }
    if (response.status === 403) {
      o.pacer.succeeded();
      return { kind: 'access-denied' };
    }
    if (response.status !== 200) throw new TeamsHistoryStopError('status');
    o.pacer.succeeded();
    let parsed: ReturnType<typeof parseTeamsPage>;
    try {
      parsed = parseTeamsPage(response.json, o.tenant, { conversation });
    } catch {
      throw new TeamsHistoryStopError('shape');
    }
    // A link that the client would not request stops the conversation now, so no caller saves it as a position.
    if (parsed.older !== undefined) linkChange(conversation, parsed.older);
    return {
      kind: 'page',
      messages: parsed.messages,
      unsupported: parsed.unsupported,
      ...(parsed.older ? { older: parsed.older } : {}),
    };
  };

  async function* pages(
    conversation: string,
    p: { since: number; from?: string },
  ): AsyncGenerator<TeamsHistoryPageStep, void, undefined> {
    let position = p.from;
    /** The links of this read: a link that comes back would read the same pages forever. */
    const seen = new Set<string>(position === undefined ? [] : [position]);
    for (;;) {
      const page = await read(conversation, position);
      if (page.kind === 'access-denied') {
        yield page;
        return;
      }
      const times = page.messages.map((m) => m.sentAt).filter(Number.isFinite);
      const oldest = times.length ? Math.min(...times) : null;
      const done = oldest !== null && oldest <= p.since ? 'window' : page.older === undefined ? 'origin' : undefined;
      if (!done && page.older !== undefined && seen.has(page.older)) throw new TeamsHistoryStopError('link');
      if (page.older !== undefined) seen.add(page.older);
      yield done ? { ...page, done } : page;
      if (done) return;
      position = page.older;
    }
  }

  return { cleared, read, pages };
}
