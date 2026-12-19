/**
 * One web app in an account's page (add-browser-session-sources D5, D7, D8): load the app for the account, observe
 * the app's own data call, and call the same endpoint again from inside the page. Collectors of several sources share
 * it (Google Calendar, Google Contacts, Google Drive). Each collector checks every request against its own call list
 * before the request starts, and maps the provider's answers to its own errors.
 *
 * - The app page must show the account's own address. Another address prevents the read. Only a completed
 *   redirect to the provider's sign-in origin or an authentication refusal establishes a lost session.
 * - A missing startup call is transient. A loaded identity signal must still match the expected account.
 * - Each request waits for the pacer. A throttle answer slows the pacer and repeats within a fixed bound. A server
 *   failure or a lost response repeats within the same bound.
 *
 * Header values and cookies stay in the page (`observe.ts`). Errors hold code labels and statuses only.
 */
import { downloadSessions } from './downloadSession';
import type { Page } from 'playwright-core';
import { providerStartup } from './providerStartup';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from './errors';
import {
  callInPage,
  fetchBytesInPage,
  InPageCallTimeoutError,
  observeRequest,
  RequestNotObservedError,
  type InPageBytes,
  type InPageCallOptions,
  type InPageResponse,
  type ObservedRequest,
  type RequestChange,
  type RequestMatch,
} from './observe';
import { pacedRequest, type Pacer } from './pacing';

/** Where a Google web app shows the signed-in address: the account chip. */
export const GOOGLE_ACCOUNT_CHIP = Object.freeze({
  selector: 'a[aria-label^="Google Account:"]',
  attribute: 'aria-label',
});

export interface WebAppOptions {
  /** The app's origin, from the run spec. */
  origin: string | undefined;
  signInOrigin?: string;
  /** The path and query of the app page that opens the account. */
  entry: string;
  /**
   * The app page that selects the account when the page at `entry` shows another signed-in account, for an app whose
   * account-selecting page costs a sign-in round trip (Outlook's `login_hint` page starts a silent authorize each
   * load). Only that mismatch opens it.
   */
  switchEntry?: string;
  /** The app's own data call that the page makes when it loads. */
  observe: Omit<RequestMatch, 'timeoutMs'>;
  /**
   * The account's address and where the page shows the signed-in address: the value of `attribute` of the element,
   * or its text when `attribute` is absent.
   */
  account?: { address: string; selector: string; attribute?: string } | WebAppAccountRead;
  pacer: Pacer;
  signal: AbortSignal;
  /** Optional shorter wait for the app's first data call, within the page startup window. */
  observeTimeoutMs?: number;
  /** Called before each request starts. It throws to stop before the request. */
  beforeRequest?: () => void;
  /**
   * Throws for a request that is not on the caller's call list. Called before each request. `origin` is the other
   * origin of a call that does not go to the app's own origin (`WebAppCall.origin`).
   */
  assertCall(method: string, pathWithQuery: string, origin?: string): void;
  /** The code label of a changed app page, for example `gcal.app`. */
  where: string;
  /** Attempts of one call after a throttle or a server failure. Default 4. */
  maxAttempts?: number;
  /** The time limit of 1 call or byte read in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). */
  callTimeoutMs?: number;
}

/** The account's address and a read of the signed-in address from the loaded page, for an app without a DOM signal. */
export interface WebAppAccountRead {
  address: string;
  /** The signed-in address, or null when the page does not show one. */
  read(page: Page): Promise<string | null>;
}

export interface WebAppPage {
  origin: string;
  /** The path of the loaded app page, for example `/calendar/u/1/r`. */
  pathname: string;
  observed: ObservedRequest;
}

const downloads = downloadSessions<WebAppPage>();

export interface WebAppCall {
  /** Only a read of an attachment can reuse an observed page across grants. */
  download?: boolean;
  /** A path on the observed request's origin, or on `origin`. */
  path: string;
  /**
   * Another origin that takes the observed request's session headers, such as Google's `clients6.google.com` APIs.
   * The page's own header values stay in the page.
   */
  origin?: string;
  method?: 'GET' | 'POST';
  json?: unknown;
  /** Query parameters to set on the observed address; null removes one. */
  query?: Readonly<Record<string, string | null>>;
  /** Request headers to set, for a payload that travels in a header. The page's own header values stay in the page. */
  headers?: Readonly<Record<string, string | null>>;
  /** Send no body. */
  dropBody?: boolean;
  /**
   * Form fields to set in the observed form body (URL-encoded or multipart); null removes one. The page's own fields,
   * such as a session token, stay in the page.
   */
  form?: Readonly<Record<string, string | null>>;
  /** Values to set in a JSON form field of the observed body (`observe.ts`, `RequestChange.formJsonSet`). */
  formJsonSet?: RequestChange['formJsonSet'];
}

/** The errors of a caller for the answers that the session classifies. */
export interface WebAppErrors {
  throttled(status: number): Error;
  unavailable(status: number | null): Error;
}

export interface WebAppBytes {
  status: number;
  type: string;
  bytes: Buffer;
}

export interface WebAppSession {
  /** The loaded app. Loads it on first use and after a navigation dropped the observed call. */
  open(): Promise<WebAppPage>;
  /** Forgets the loaded app, so the next call loads it again. */
  reset(): void;
  /**
   * One call of the observed endpoint with a changed path and body. Returns every answer that is not a lost session,
   * a throttle or a server failure: the caller maps a 4xx answer itself.
   */
  call(change: WebAppCall, errors: WebAppErrors): Promise<InPageResponse>;
  /** A GET of `path` on the app's origin with the page's cookies, as a browser download reads it. */
  fetchBytes(path: string, errors: WebAppErrors): Promise<WebAppBytes>;
}

const onOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === new URL(origin).origin;
  } catch {
    return false;
  }
};

const isAbort = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

/** The path with the changed query parameters that are set, as the call list checks it. */
function withQuery(path: string, query: Readonly<Record<string, string | null>> | undefined): string {
  const set = Object.entries(query ?? {}).filter((entry): entry is [string, string] => entry[1] !== null);
  return set.length ? `${path}?${new URLSearchParams(set).toString()}` : path;
}

/** The loaded page shows another signed-in account than the expected one. */
class OtherAccountShownError extends Error {
  constructor() {
    super('the app page shows another account');
    this.name = 'OtherAccountShownError';
  }
}

/** The page could not load the app. The scheduler can try again. */
export class AppPageUnavailableError extends Error {
  override readonly name = 'AppPageUnavailableError';
  readonly code = 'source-check-failed';
}

const retryable = (status: number): boolean => status === 0 || status === 408 || status >= 500;

/** The address that a signal attribute shows, lower case, or null. */
function addressIn(value: string | null): string | null {
  return /[^\s()<>@]+@[^\s()<>@]+\.[^\s()<>@]+/.exec(value ?? '')?.[0]?.toLowerCase() ?? null;
}

export function createWebAppSession(page: Page, o: WebAppOptions): WebAppSession {
  let session: Promise<WebAppPage> | null = null;
  const maxAttempts = o.maxAttempts ?? 4;
  /** Each in-page call sees the run's abort and ends at its time limit. */
  const inPage: InPageCallOptions = {
    signal: o.signal,
    ...(o.callTimeoutMs !== undefined ? { timeoutMs: o.callTimeoutMs } : {}),
  };

  /**
   * Loads `entry`, and once more when that load did not finish (a failed navigation, the app's call not seen in time, no
   * account shown yet). An observation timeout cannot establish a provider response change.
   */
  async function loadTwice(entry: string): Promise<WebAppPage> {
    const startup = providerStartup(o.signal);
    try {
      return await loadAt(entry, startup);
    } catch (error) {
      if (!(error instanceof BrowserNeedsUpdateError || error instanceof RequestNotObservedError) || o.signal.aborted)
        throw error;
      try {
        if (Date.now() >= startup.until()) throw error;
        return await loadAt(entry, startup);
      } catch (retry) {
        if (retry instanceof RequestNotObservedError) throw new AppPageUnavailableError('App request not observed');
        throw retry;
      }
    }
  }

  async function load(): Promise<WebAppPage> {
    try {
      return await loadTwice(o.entry);
    } catch (error) {
      if (!(error instanceof OtherAccountShownError)) throw error;
      if (o.switchEntry === undefined) throw error;
      return loadTwice(o.switchEntry);
    }
  }

  async function loadAt(entry: string, startup: ReturnType<typeof providerStartup>): Promise<WebAppPage> {
    const origin = o.origin;
    if (!origin) throw new BrowserNeedsUpdateError(o.where);
    o.assertCall('GET', entry);
    o.beforeRequest?.();
    using _request = await pacedRequest(o.pacer, o.signal);
    let observed: ObservedRequest;
    try {
      observed = await observeRequest(
        page,
        { ...o.observe, ...(o.observeTimeoutMs ? { timeoutMs: o.observeTimeoutMs } : {}) },
        async () => {
          try {
            await startup.navigate(page, `${origin}${entry}`, o.observeTimeoutMs === undefined ? undefined : 30_000);
          } catch (error) {
            if (isAbort(error, o.signal)) throw error;
            throw new AppPageUnavailableError('Navigation failed');
          }
          // The provider sends a signed-out visitor to its sign-in page.
          if (!onOrigin(page.url(), origin)) {
            if (o.signInOrigin && onOrigin(page.url(), o.signInOrigin)) throw new BrowserSignInNeededError();
            throw new AppPageUnavailableError('Unexpected page origin');
          }
        },
        o.signal,
        startup,
      );
    } catch (error) {
      if (
        error instanceof BrowserSignInNeededError ||
        error instanceof AppPageUnavailableError ||
        isAbort(error, o.signal)
      )
        throw error;
      // A signed-out app can send the visitor to the sign-in page from its own script, after the page loaded and before
      // its call (Outlook on the web does): that is a sign-in, not a load that did not finish.
      if (o.signInOrigin && onOrigin(page.url(), o.signInOrigin)) throw new BrowserSignInNeededError();
      if (!onOrigin(page.url(), origin)) throw new AppPageUnavailableError('App did not load');
      if (error instanceof RequestNotObservedError) throw error;
      throw new BrowserNeedsUpdateError(o.where);
    }
    if (o.account && 'read' in o.account) {
      const address = addressIn(await o.account.read(page).catch(() => null));
      if (address === null) throw new BrowserNeedsUpdateError(o.where);
      if (address !== o.account.address.trim().toLowerCase()) throw new OtherAccountShownError();
    } else if (o.account) {
      const { selector, attribute } = o.account;
      const shown = await page
        .evaluate(
          ({ s, a }) => {
            const element = (
              globalThis as unknown as {
                document: {
                  querySelector(
                    q: string,
                  ): { getAttribute(n: string): string | null; textContent: string | null } | null;
                };
              }
            ).document.querySelector(s);
            return (a === null ? element?.textContent : element?.getAttribute(a)) ?? null;
          },
          { s: selector, a: attribute ?? null },
        )
        .catch(() => null);
      const address = addressIn(shown);
      if (address === null) throw new BrowserNeedsUpdateError(o.where);
      // The provider opened another of its signed-in accounts: this account's session is gone.
      if (address !== o.account.address.trim().toLowerCase()) throw new OtherAccountShownError();
    }
    o.pacer.succeeded();
    return { origin, pathname: new URL(page.url()).pathname, observed };
  }

  function open(): Promise<WebAppPage> {
    session ??= load().catch((error: unknown) => {
      session = null;
      throw error;
    });
    return session;
  }

  async function call(change: WebAppCall, errors: WebAppErrors): Promise<InPageResponse> {
    const identity = change.download && o.account && 'read' in o.account ? o.account : undefined;
    if (identity && !session) {
      const previous = downloads.take(page, identity.address, o.origin);
      if (
        previous &&
        addressIn(await identity.read(page).catch(() => null)) === identity.address.trim().toLowerCase()
      ) {
        session = Promise.resolve(previous);
      }
    }
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      const app = await open();
      const method = change.method ?? 'POST';
      o.assertCall(method, withQuery(change.path, change.query), change.origin);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      let response: InPageResponse;
      try {
        response = await callInPage(
          page,
          app.observed,
          {
            path: change.path,
            ...(change.origin ? { origin: change.origin } : {}),
            method,
            ...(change.json !== undefined ? { json: change.json } : {}),
            ...(change.query ? { query: change.query } : {}),
            ...(change.headers ? { headers: change.headers } : {}),
            ...(change.dropBody ? { dropBody: true } : {}),
            ...(change.form ? { form: change.form } : {}),
            ...(change.formJsonSet ? { formJsonSet: change.formJsonSet } : {}),
          },
          inPage,
        );
      } catch (error) {
        // The page navigated or dropped the observed call: load the app again once.
        // A single-attempt session (a write) never repeats: the call can have reached the provider.
        session = null;
        // A call with no answer in time is a passing failure of the run, not a changed app. It is not repeated here:
        // a second wait would hold the account's page for twice the limit.
        if (error instanceof InPageCallTimeoutError) throw errors.unavailable(null);
        if (attempt < Math.min(2, maxAttempts) && !isAbort(error, o.signal)) continue;
        if (isAbort(error, o.signal)) throw error;
        throw errors.unavailable(null);
      }
      if (response.status === 401) {
        // A session header that the page computed can expire while the session holds: load the app again once.
        session = null;
        if (attempt < Math.min(2, maxAttempts)) continue;
        throw new BrowserSignInNeededError();
      }
      if (response.status === 429) {
        // The provider's own retry time wins when it is longer (D8).
        o.pacer.throttled(response.retryAfterMs);
        if (attempt < maxAttempts) continue;
        throw errors.throttled(429);
      }
      if (retryable(response.status)) {
        if (attempt < maxAttempts) continue;
        throw errors.unavailable(response.status);
      }
      o.pacer.succeeded();
      if (identity && response.status === 200) downloads.remember(page, identity.address, o.signal, app);
      return response;
    }
  }

  async function fetchBytes(path: string, errors: WebAppErrors): Promise<WebAppBytes> {
    for (let attempt = 1; ; attempt++) {
      o.signal.throwIfAborted();
      const app = await open();
      o.assertCall('GET', path);
      o.beforeRequest?.();
      using _request = await pacedRequest(o.pacer, o.signal);
      let result: InPageBytes | null;
      try {
        result = await fetchBytesInPage(page, `${app.origin}${path}`, inPage);
      } catch (error) {
        if (!(error instanceof InPageCallTimeoutError)) throw error;
        // As a call above: a passing failure, not repeated here.
        session = null;
        throw errors.unavailable(null);
      }
      if (result === null) {
        session = null;
        if (attempt < 2) continue;
        throw errors.unavailable(null);
      }
      if (result.status === 401) throw new BrowserSignInNeededError();
      if (!onOrigin(result.url, app.origin)) {
        if (o.signInOrigin && onOrigin(result.url, o.signInOrigin)) throw new BrowserSignInNeededError();
        throw errors.unavailable(null);
      }
      if (result.status === 429) {
        o.pacer.throttled();
        if (attempt < maxAttempts) continue;
        throw errors.throttled(429);
      }
      if (retryable(result.status)) {
        if (attempt < maxAttempts) continue;
        throw errors.unavailable(result.status);
      }
      o.pacer.succeeded();
      return { status: result.status, type: result.type, bytes: result.bytes };
    }
  }

  return { open, reset: () => void (session = null), call, fetchBytes };
}

/** The `/u/<n>/` account index of a Google app page path, or null. */
export function googleUserIndex(pathname: string): string | null {
  return /\/u\/(\d{1,2})(\/|$)/.exec(pathname)?.[1] ?? null;
}
