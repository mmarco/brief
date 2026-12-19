/**
 * The Gmail web app in the account's page (add-browser-session-sources D5): loading the app, the observed sync call,
 * calls of the sync endpoint from inside the page and the raw message download. The Gmail browser client (reads) and
 * the Gmail browser writer (compose) share it. Each caller checks every request against its own call list before the
 * request starts. Header values and cookies stay in the page (`observe.ts`).
 */
import { downloadSessions } from '../../../shared/node/browser-session/downloadSession';
import type { Page } from '../../../shared/node/browser-session/attach';
import { providerStartup } from '../../../shared/node/browser-session/providerStartup';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import {
  callInPage,
  InPageCallTimeoutError,
  observeRequest,
  ObservedBodyUnchangeableError,
  RequestNotObservedError,
  type InPageResponse,
  type ObservedRequest,
  type RequestChange,
} from '../../../shared/node/browser-session/observe';
import { pacedRequest, type Pacer } from '../../../shared/node/browser-session/pacing';
import { AppPageUnavailableError } from '../../../shared/node/browser-session/webApp';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { classifyResponse, parseShape, type SignedOutSignals } from '../../../shared/node/browser-session/shape';
import { googleAccountKey } from '../../../source/accountKeys';
import { requireSource } from '../../../source/contract';
import { SourceItemError } from '../../../source/itemErrors';
import { GmailApiError, GmailRateLimitError } from '../errors';
import { GmailSourceAbsentError } from '../source-client';
import { GMAIL_SYNC, gmailGlobalsShape } from './shapes';

export interface GmailAppOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The app opens that account's mailbox through Google's `authuser`. */
  account?: string;
  /** How long to wait for the web app's first sync call. Default 30 s. */
  observeTimeoutMs?: number;
  /** Called before each request starts. It throws to stop before the request (the compose hold, D10). */
  beforeRequest?: () => void;
  /** Throws for a request that is not on the caller's call list. Called before each request. */
  assertCall(method: string, pathWithQuery: string, body?: unknown): void;
  /** The operation label of transport errors, as the Gmail diagnostics allowlist names it. */
  what: string;
}

export interface GmailApp {
  origin: string;
  user: string;
  ik: string;
  email: string;
  observed: ObservedRequest;
}

export interface GmailAppSession {
  /** The loaded app. Loads it on first use and after a navigation dropped the observed call. */
  open(): Promise<GmailApp>;
  /** Forgets the loaded app, so the next call loads it again. */
  reset(): void;
  /**
   * Throws `BrowserSignInNeededError` when the page now shows another Google identity than the account. Writers call
   * it immediately before every change (draft, send, discard, star).
   */
  assertAccount(): Promise<void>;
  /** One call of the sync endpoint `/sync/u/<n>/i/<kind>`, paced, classified and retried within bounds. */
  sync(kind: 'bv' | 'fd' | 's', body: unknown, o?: { retry?: boolean }): Promise<unknown>;
  /**
   * One page of a search, through the web app's own list call (`bv`) with the search, the page size, the page number
   * and the cursor changed (`GMAIL_SYNC.list`). The cursor comes from the previous page's answer in the `sections`
   * form. The first use makes the web app send its list call once, with a search that finds nothing, so the client
   * can reuse that request.
   */
  search(q: string, page: number, pageSize: number, cursor?: string): Promise<unknown>;
  /** The details of threads by their sync ids (`fd`, the request form of the web app's own detail calls). */
  threads(syncThreadIds: readonly string[]): Promise<unknown>;
  /** The raw RFC 822 bytes of one message. */
  raw(id: string, use?: 'attachment'): Promise<Buffer>;
}

const SIGNED_OUT: SignedOutSignals = { statuses: [401] };
const MAX_ATTEMPTS = 4;
const GMAIL_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

interface AppSession {
  origin: string;
  user: string;
  ik: string;
  email: string;
  observed: ObservedRequest;
  /** The web app's own list call, observed on first use. */
  list?: Promise<ObservedRequest> | undefined;
}

const downloads = downloadSessions<AppSession>();

interface RawResult {
  status: number;
  url: string;
  type: string;
  body: string;
}
type RawFailure = { failureClass: 'fetch' | 'body' | 'page' };

const onOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
};

const isAbort = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

const retryable = (status: number): boolean => status === 0 || status === 408 || status >= 500;

/** Google answers can start with `)]}'` to stop script inclusion: the JSON follows it. */
function answerJson(response: InPageResponse): unknown {
  if (response.json !== null || response.text === null) return response.json;
  try {
    return JSON.parse(response.text.replace(/^\)\]\}'[^\n]*\n/, '')) as unknown;
  } catch {
    return null;
  }
}

/** The raw message download goes from the app's origin to Google's attachment host, under `googleusercontent.com`. */
const RAW_HOST = /(^|\.)googleusercontent\.com$/;

/** What 1 answer of the raw message download means. */
export type RawVerdict = 'ok' | 'sign-in-needed' | 'unreadable' | 'throttled' | 'retry' | 'absent';

/**
 * The meaning of 1 answer of the raw message download (make-source-imports-resilient 4.2). A sign-in page or a 401
 * is a lost sign-in. An answer from a host that is not the app's origin or Google's attachment host, an HTML page, or
 * another status is `unreadable`: a fault of that 1 message. A 429 is a slow-down, and a 5xx or no status is tried
 * again. A 404 is a message that Gmail no longer gives.
 */
export function rawVerdict(
  result: { status: number; url: string; type: string },
  appOrigin: string,
  signInOrigin: string | null,
): RawVerdict {
  if (result.status === 401 || (signInOrigin !== null && onOrigin(result.url, signInOrigin))) return 'sign-in-needed';
  // The download answers from the app's origin or from Google's attachment host after a redirect.
  const finalHost = (() => {
    try {
      return new URL(result.url).hostname;
    } catch {
      return '';
    }
  })();
  if (!onOrigin(result.url, appOrigin) && !RAW_HOST.test(finalHost)) return 'unreadable';
  if (result.status === 429) return 'throttled';
  if (retryable(result.status)) return 'retry';
  if (result.status === 404) return 'absent';
  if (result.status !== 200 || /text\/html/i.test(result.type)) return 'unreadable';
  return 'ok';
}

export function createGmailAppSession(page: Page, o: GmailAppOptions): GmailAppSession {
  let session: Promise<AppSession> | null = null;

  function checkAppOrigin(origin: string): void {
    if (onOrigin(page.url(), origin)) return;
    if (onOrigin(page.url(), o.origins.signIn)) throw new BrowserSignInNeededError();
    throw new GmailApiError(0, null, o.what);
  }

  async function load(): Promise<AppSession> {
    const origin = o.origins.app.mail;
    if (!origin) throw new BrowserNeedsUpdateError('gmail.origins');
    const path = o.account ? `/mail/u/?authuser=${encodeURIComponent(o.account)}` : '/mail/u/0/';
    o.assertCall('GET', path);
    o.beforeRequest?.();
    using _request = await pacedRequest(o.pacer, o.signal);
    const startup = providerStartup(o.signal);
    let observed: ObservedRequest;
    try {
      observed = await observeRequest(
        page,
        { method: 'POST', urlIncludes: '/sync/u/', ...(o.observeTimeoutMs ? { timeoutMs: o.observeTimeoutMs } : {}) },
        async () => {
          try {
            await startup.navigate(page, `${origin}${path}`);
          } catch (error) {
            if (isAbort(error, o.signal)) throw error;
            throw new GmailApiError(0, null, o.what);
          }
          // Google sends a signed-out visitor to its sign-in page.
          checkAppOrigin(origin);
        },
        o.signal,
        startup,
      );
    } catch (error) {
      if (error instanceof BrowserSignInNeededError || error instanceof GmailApiError || isAbort(error, o.signal))
        throw error;
      checkAppOrigin(origin);
      if (error instanceof RequestNotObservedError) {
        // A loaded page can expose an incompatible identity structure even when it never starts sync.
        const malformed = await page
          .evaluate(() => {
            const globals = (globalThis as { GLOBALS?: unknown }).GLOBALS;
            return globals !== undefined && !Array.isArray(globals);
          })
          .catch(() => false);
        o.signal.throwIfAborted();
        if (!malformed) throw new AppPageUnavailableError('App request not observed');
      }
      throw new BrowserNeedsUpdateError('gmail.app');
    }
    const globals = await page
      .evaluate(() => {
        const g = (globalThis as { GLOBALS?: unknown }).GLOBALS;
        return Array.isArray(g) ? { ik: g[9] as unknown, email: g[10] as unknown } : null;
      })
      .catch(() => null);
    const { ik, email } = parseShape(gmailGlobalsShape, globals, 'gmail.globals');
    const user = /^\/mail\/u\/(\d+)\//.exec(new URL(page.url()).pathname)?.[1];
    if (user === undefined) throw new BrowserNeedsUpdateError('gmail.app');
    o.pacer.succeeded();
    return { origin, user, ik, email, observed };
  }

  function open(): Promise<AppSession> {
    session ??= load().catch((error: unknown) => {
      session = null;
      throw error;
    });
    return session;
  }

  /** The web app's own list call: observed once for each loaded app, by a search that finds nothing. */
  function listRequest(app: AppSession): Promise<ObservedRequest> {
    app.list ??= (async () => {
      const path = `/sync/u/${app.user}/i/bv`;
      o.assertCall('POST', path);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      const nothing = `rfc822msgid:brief-${Date.now().toString(36)}@brief.invalid`;
      try {
        return await observeRequest(
          page,
          { method: 'POST', urlIncludes: path, ...(o.observeTimeoutMs ? { timeoutMs: o.observeTimeoutMs } : {}) },
          // The search route of the web app: it lists threads and opens none.
          () => page.evaluate(`location.hash = ${JSON.stringify(`#search/${encodeURIComponent(nothing)}`)}`),
          o.signal,
        );
      } catch (error) {
        if (isAbort(error, o.signal)) throw error;
        checkAppOrigin(app.origin);
        if (error instanceof RequestNotObservedError) throw new AppPageUnavailableError('List request not observed');
        throw new BrowserNeedsUpdateError('gmail.list');
      }
    })().catch((error: unknown) => {
      app.list = undefined;
      throw error;
    });
    return app.list;
  }

  /** One call of the web app's sync endpoint, paced, classified and retried within bounds. */
  async function syncCall(kind: 'bv' | 'fd' | 's', body: unknown, c: { retry?: boolean } = {}): Promise<unknown> {
    return send(kind, { json: body }, c);
  }

  async function send(
    kind: 'bv' | 'fd' | 's',
    change: Pick<RequestChange, 'json' | 'jsonSet'>,
    c: { retry?: boolean; list?: boolean } = {},
  ): Promise<unknown> {
    // A call that changes state is not repeated after a failure that may have applied it: `retry: false` repeats it
    // only after a throttle answer, which applies nothing (gmail-compose: at most 3 retries, with growing waits).
    const attempts = c.retry === false ? 1 : MAX_ATTEMPTS;
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      const app = await open();
      const observed = c.list ? await listRequest(app) : app.observed;
      const path = `/sync/u/${app.user}/i/${kind}`;
      o.assertCall('POST', path, change.json);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      let response: InPageResponse;
      try {
        response = await callInPage(page, observed, { path, method: 'POST', ...change }, { signal: o.signal });
      } catch (error) {
        if (error instanceof ObservedBodyUnchangeableError) throw new BrowserNeedsUpdateError(`gmail.${kind}`);
        if (o.signal.aborted) throw error;
        // The page navigated or dropped the observed call: load the app again once.
        session = null;
        // A call with no answer in time is a passing failure, and is not repeated: a second wait would hold the
        // account's page for twice the limit.
        if (error instanceof InPageCallTimeoutError) throw new GmailApiError(0, null, o.what);
        if (attempt < Math.min(2, attempts) && !(error instanceof Error && error.name === 'AbortError')) continue;
        throw new GmailApiError(0, null, o.what);
      }
      const verdict = classifyResponse(response, SIGNED_OUT);
      if (verdict === 'sign-in-needed') throw new BrowserSignInNeededError();
      if (verdict === 'throttled') {
        o.pacer.throttled();
        if (attempt < MAX_ATTEMPTS) continue;
        throw new GmailRateLimitError(o.what);
      }
      if (verdict === 'transient') {
        if (attempt < attempts && retryable(response.status)) continue;
        throw new GmailApiError(response.status, null, o.what);
      }
      o.pacer.succeeded();
      return answerJson(response);
    }
  }

  const search = (q: string, pageNumber: number, pageSize: number, cursor?: string): Promise<unknown> =>
    send(
      'bv',
      {
        jsonSet: [
          { path: GMAIL_SYNC.list.query, value: q },
          { path: GMAIL_SYNC.list.pageSize, value: pageSize },
          { path: GMAIL_SYNC.list.page, value: pageNumber },
          // Always set: a request without a cursor starts a new walk.
          { path: GMAIL_SYNC.list.cursor, value: cursor ?? null },
        ],
      },
      { list: true },
    );

  const threads = (syncThreadIds: readonly string[]): Promise<unknown> =>
    send('fd', { json: [syncThreadIds.map((id) => [id, 1, null, null, 1]), 2] });

  /** The raw message bytes, through the page's own cookies. Nothing is decoded in the page. */
  async function rawMessage(id: string, use?: 'attachment'): Promise<Buffer> {
    requireSource(GMAIL_ID_RE.test(id), 'invalid-gmail-id');
    const account = use === 'attachment' ? o.account : undefined;
    if (account && !session) {
      const previous = downloads.take(page, account, o.origins.app.mail);
      if (previous) session = Promise.resolve(previous);
    }
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      const app = await open();
      if (account) {
        checkAppOrigin(app.origin);
        await assertAccount();
      }
      const query = new URLSearchParams({
        ui: '2',
        ik: app.ik,
        view: 'att',
        th: id,
        attid: '0',
        disp: 'comp',
        safe: '1',
      });
      const path = `/mail/u/${app.user}/?${query.toString()}&zw`;
      o.assertCall('GET', path);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      const result = await page
        .evaluate(async (url: string): Promise<RawResult | RawFailure> => {
          let response: Response;
          try {
            response = await fetch(url, { credentials: 'include' });
          } catch {
            return { failureClass: 'fetch' };
          }
          try {
            const bytes = new Uint8Array(await response.arrayBuffer());
            let binary = '';
            for (let i = 0; i < bytes.length; i += 0x8000)
              binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
            return {
              status: response.status,
              url: response.url,
              type: response.headers.get('content-type') ?? '',
              body: btoa(binary),
            };
          } catch {
            return { failureClass: 'body' };
          }
        }, `${app.origin}${path}`)
        .catch((): RawFailure => ({ failureClass: 'page' }));
      o.signal.throwIfAborted();
      if ('failureClass' in result) {
        session = null;
        if (attempt < 2) continue;
        throw Object.assign(new GmailApiError(0, null, o.what), { failureClass: result.failureClass });
      }
      const signInOrigin = (() => {
        try {
          return new URL(o.origins.signIn).origin;
        } catch {
          return null;
        }
      })();
      const verdict = rawVerdict(result, app.origin, signInOrigin);
      if (verdict === 'sign-in-needed') throw new BrowserSignInNeededError();
      // The answer for this 1 message has another form: the run's tally decides when many of them mean a changed page.
      if (verdict === 'unreadable') throw new SourceItemError('gmail-message-unreadable', 'message', id);
      if (verdict === 'throttled') {
        o.pacer.throttled();
        if (attempt < MAX_ATTEMPTS) continue;
        throw new GmailRateLimitError(o.what);
      }
      if (verdict === 'retry') {
        if (attempt < MAX_ATTEMPTS) continue;
        // A 5xx for this message after the retries: the message is set aside, and 5 in a row end the run.
        if (result.status >= 500) throw new SourceItemError('gmail-message-unavailable', 'message', id);
        throw new GmailApiError(result.status, null, o.what);
      }
      // A message that Gmail no longer returns: no proof of deletion (D5a).
      if (verdict === 'absent') throw new GmailSourceAbsentError();
      o.pacer.succeeded();
      if (account) downloads.remember(page, account, o.signal, app);
      return Buffer.from(result.body, 'base64');
    }
  }

  /**
   * The page's signed-in address, read again from the page now, must be the account's (review 14.1, finding 2). A
   * writer calls it immediately before each change, as the import compares the profile address before it reads.
   */
  async function assertAccount(): Promise<void> {
    const app = await open();
    const shown = await page
      .evaluate(() => {
        const g = (globalThis as { GLOBALS?: unknown }).GLOBALS;
        return Array.isArray(g) ? (g[10] as unknown) : null;
      })
      .catch(() => null);
    const key = (address: unknown): string | null => {
      try {
        return typeof address === 'string' ? googleAccountKey(address) : null;
      } catch {
        return null;
      }
    };
    const expected = key(o.account ?? app.email);
    if (expected === null || key(shown) !== expected || key(app.email) !== expected)
      throw new BrowserSignInNeededError();
  }

  return {
    open,
    reset: () => void (session = null),
    assertAccount,
    sync: syncCall,
    search,
    threads,
    raw: rawMessage,
  };
}
