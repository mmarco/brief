/**
 * The Slack web client in a workspace's page (add-browser-session-sources D5, D7, D8): loading the client for the
 * workspace, the observed web API call, and Slack web API methods called again from inside the page. The browser
 * workspace source (reads) and the browser write client (sends and reactions) share it. Each caller checks every
 * request against its own reviewed method list before the request starts.
 *
 * A web API call reuses the client's own observed call: its address (with the page's routing query) and its form
 * body (with the page's token). Brief sets only the method's path and its own form fields. The token and the cookies
 * stay in the page: no value of them reaches Node, a log, an error or a returned value.
 *
 * Slack answers HTTP 200 with `ok` and `error`. An `error` that says the session is gone throws
 * `BrowserSignInNeededError`. `ratelimited` (or HTTP 429 twice in a row, after a wait of twice Slack's retry time)
 * throws `slack-rate-paused`. Any other refusal throws `SlackApiRefusedError` with Slack's code only.
 *
 * Fixture design, confirmed by tasks 15.x: the client page is `/client/<team>`, and the observed call is the client's
 * first `POST /api/<method>` with the routing query.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import { noteAuthenticatedRead } from '../../../shared/node/authenticatedRead.js';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { pacedRequest, type Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import {
  callInPage,
  fetchBytesInPage,
  InPageCallTimeoutError,
  type InPageBytes,
  type InPageResponse,
} from '../../../shared/node/browser-session/observe';
import { parseShape } from '../../../shared/node/browser-session/shape';
import { createWebAppSession, type WebAppErrors } from '../../../shared/node/browser-session/webApp';
import { SlackError } from '../errors';
import { slackAuthTestShape } from './shapes';

/** Slack's codes that say the session is gone (signed out, expired or revoked). */
export const SLACK_SIGNED_OUT_ERRORS: ReadonlySet<string> = new Set([
  'invalid_auth',
  'not_authed',
  'token_revoked',
  'token_expired',
  'account_inactive',
  'user_removed_from_team',
  'team_disabled',
  'org_login_required',
]);

/** A Slack code: snake case only, so no free text from an answer can pass as a code. */
const SLACK_CODE = /^[a-z][a-z0-9_]{0,63}$/;

/** Slack refused a call with a code that is not a lost session or a rate limit. */
export class SlackApiRefusedError extends SlackError {
  /** Slack's code, or `refused` when Slack gave none that Brief can keep. */
  readonly slackCode: string;
  constructor(code: string) {
    const kept = SLACK_CODE.test(code) ? code : 'refused';
    super('slack-forbidden', `slack refused the call (${kept})`);
    this.name = 'SlackApiRefusedError';
    this.slackCode = kept;
  }
}

/**
 * Slack answered a web API call with a server failure (5xx, or no response) after the session's retries. The code
 * stays `slack-offline`. The read of 1 conversation turns it into the failure of that conversation
 * (make-source-imports-resilient 9.2). A session check that fails this way, or a call with no answer in time, stays a
 * plain `slack-offline`.
 */
export class SlackServerError extends SlackError {
  constructor() {
    super('slack-offline');
    this.name = 'SlackServerError';
  }
}

/** The client page path of a workspace, and a file download path, as the call lists check them. */
export const SLACK_CLIENT_PAGE = /^\/client\/T[A-Z0-9]{1,39}$/;
export const SLACK_FILE_DOWNLOAD = /^\/files-pri\/T[A-Z0-9]{1,39}-F[A-Z0-9]{1,39}\/download\/[^/?#]{1,255}$/;
/** A web API method path. */
export const SLACK_API_PATH = /^\/api\/([a-zA-Z]+(?:\.[a-zA-Z]+){1,3})$/;

export interface SlackAppOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's workspace (team) and signed-in user. The page must answer for exactly these. */
  team: string;
  user: string;
  /** Throws for a request that is not on the caller's reviewed list. Called before each request. */
  assertCall(method: string, pathWithQuery: string): void;
  /** Called before each request starts. It throws to stop before the request. */
  beforeRequest?: () => void;
  /** Attempts of one call after a throttle or a server failure. Reads: 2. A write: 1. */
  maxAttempts: number;
  observeTimeoutMs?: number;
  /** The time limit of 1 call or file read in the page. Default `IN_PAGE_CALL_TIMEOUT_MS` (60 s). */
  callTimeoutMs?: number;
}

export interface SlackAppSession {
  /** Read auth.test and confirm the exact workspace and user. */
  verifyIdentity(): Promise<void>;
  /** One web API method with Brief's form fields. Returns Slack's answer when `ok` is true. */
  api(method: string, form?: Readonly<Record<string, string>>): Promise<Record<string, unknown>>;
  /**
   * The bytes of a file download address of the workspace, read with the page's cookies. A read with no answer in
   * time, or 2 server failures, throws `slack-file-read-failed`, a failure of that 1 file (make-source-imports-resilient
   * 16.2). A read with no answer in time is not repeated. A failed session check stays `slack-offline`.
   */
  fetchFile(url: string): Promise<Buffer>;
  /**
   * One write method, sent at most once: no retry of any kind, not after a throttle, a server failure or a page that
   * failed during the call. A throw from it after the request can have left the page is an uncertain write: the
   * caller never sends again. A call with no answer in time, or an abort of `po.signal` while it runs, is such a throw.
   * Slack's refusal (`ok: false`) and HTTP 429 are definite non-dispatch: `SlackApiRefusedError` and
   * `SlackWriteRateLimitedError`.
   */
  postOnce(
    method: string,
    form: Readonly<Record<string, string>>,
    po?: { signal?: AbortSignal },
  ): Promise<Record<string, unknown>>;
}

/** Slack refused a write with a rate limit: nothing was sent. `retryAfterSeconds` is Slack's own time, when it gave one. */
export class SlackWriteRateLimitedError extends SlackError {
  constructor(readonly retryAfterSeconds: number | undefined) {
    super('slack-rate-paused');
    this.name = 'SlackWriteRateLimitedError';
  }
}

export function createSlackAppSession(page: Page, o: SlackAppOptions): SlackAppSession {
  if (!/^T[A-Z0-9]{1,39}$/.test(o.team) || !/^[UW][A-Z0-9]{1,39}$/.test(o.user))
    throw new BrowserNeedsUpdateError('slack.account', 'account');
  // Slack's retry time is waited out twice (D119): the pacer gets the doubled time.
  const pacer: Pacer = {
    beforeRequest: (signal) => o.pacer.beforeRequest(signal),
    throttled: (retryAfterMs) => o.pacer.throttled(retryAfterMs === undefined ? undefined : retryAfterMs * 2),
    succeeded: () => o.pacer.succeeded(),
  };
  const webApp = createWebAppSession(page, {
    origin: o.origins.app.client,
    signInOrigin: o.origins.signIn,
    entry: `/client/${o.team}`,
    observe: { method: 'POST', urlIncludes: '/api/' },
    pacer,
    signal: o.signal,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    ...(o.callTimeoutMs !== undefined ? { callTimeoutMs: o.callTimeoutMs } : {}),
    maxAttempts: o.maxAttempts,
    assertCall: o.assertCall,
    where: 'slack.client',
  });
  const timeout = o.callTimeoutMs !== undefined ? { timeoutMs: o.callTimeoutMs } : {};
  const errors = {
    throttled: () => new SlackError('slack-rate-paused'),
    unavailable: () => new SlackError('slack-offline'),
  };
  /** A method call: a server failure after the retries is a `SlackServerError`; no answer in time stays offline. */
  const callErrors = {
    ...errors,
    unavailable: (status: number | null) =>
      status === null ? new SlackError('slack-offline') : new SlackServerError(),
  };
  let verified: Promise<void> | null = null;

  async function call(
    method: string,
    form: Readonly<Record<string, string>>,
    answerErrors: WebAppErrors = callErrors,
  ): Promise<Record<string, unknown>> {
    return answerOf(method, await webApp.call({ path: `/api/${method}`, method: 'POST', form }, answerErrors));
  }

  function answerOf(method: string, response: InPageResponse): Record<string, unknown> {
    const body = response.json;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      if (response.status === 403 || response.status === 404) throw new SlackApiRefusedError(`http_${response.status}`);
      throw new BrowserNeedsUpdateError(`slack.${method}`, method === 'auth.test' ? 'account' : 'source');
    }
    const answer = body as Record<string, unknown>;
    if (answer.ok === true) return answer;
    if (answer.ok !== false)
      throw new BrowserNeedsUpdateError(`slack.${method}`, method === 'auth.test' ? 'account' : 'source');
    const code = typeof answer.error === 'string' ? answer.error : '';
    if (SLACK_SIGNED_OUT_ERRORS.has(code)) throw new BrowserSignInNeededError();
    if (code === 'ratelimited') throw new SlackError('slack-rate-paused');
    throw new SlackApiRefusedError(code);
  }

  /** The session must belong to the account's workspace and user: another user's session is never read. */
  function verify(): Promise<void> {
    verified ??= call('auth.test', {}, errors)
      .then((answer) => {
        const who = parseShape(slackAuthTestShape, answer, 'slack.auth.test', 'account');
        if (who.team_id !== o.team || who.user_id !== o.user) throw new SlackError('slack-offline');
        noteAuthenticatedRead();
      })
      .catch((error: unknown) => {
        verified = null;
        throw error;
      });
    return verified;
  }

  return {
    verifyIdentity: verify,
    async api(method, form = {}) {
      await verify();
      return call(method, form);
    },
    async postOnce(method, form, po = {}) {
      const signal = po.signal ?? o.signal;
      await verify();
      const path = `/api/${method}`;
      const loaded = await webApp.open();
      o.assertCall('POST', path);
      o.beforeRequest?.();
      using _request = await pacedRequest(pacer, signal);
      // A throw here leaves the outcome uncertain: the caller decides, and nothing sends again. That includes the call's
      // time limit and an abort: the page aborts its fetch, but the request can have reached Slack.
      const response = await callInPage(page, loaded.observed, { path, method: 'POST', form }, { signal, ...timeout });
      if (response.status === 401) throw new BrowserSignInNeededError();
      if (response.status === 429) {
        o.pacer.throttled(response.retryAfterMs === undefined ? undefined : response.retryAfterMs * 2);
        throw new SlackWriteRateLimitedError(
          response.retryAfterMs === undefined ? undefined : Math.ceil(response.retryAfterMs / 1000),
        );
      }
      if (response.status === 0 || response.status === 408 || response.status >= 500)
        throw new SlackError('slack-offline');
      let answer: Record<string, unknown>;
      try {
        answer = answerOf(method, response);
      } catch (error) {
        // Slack's own `ratelimited` refusal sent nothing either.
        if (
          error instanceof SlackError &&
          error.code === 'slack-rate-paused' &&
          !(error instanceof SlackWriteRateLimitedError)
        )
          throw new SlackWriteRateLimitedError(undefined);
        throw error;
      }
      o.pacer.succeeded();
      return answer;
    },
    async fetchFile(url) {
      await verify();
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        throw new BrowserNeedsUpdateError('slack.file');
      }
      const allowed = [o.origins.app.files, o.origins.app.client].filter((x): x is string => !!x);
      if (!allowed.includes(target.origin) || target.search || target.hash)
        throw new BrowserNeedsUpdateError('slack.file');
      o.assertCall('GET', target.pathname);
      for (let attempt = 1; ; attempt++) {
        o.signal.throwIfAborted();
        o.beforeRequest?.();
        using _request = await pacedRequest(pacer, o.signal);
        let result: InPageBytes | null;
        try {
          result = await fetchBytesInPage(page, target.href, { signal: o.signal, ...timeout });
        } catch (error) {
          // A read with no answer in time is a failure of this file. It is not repeated: a second wait would hold the
          // account's page for twice the limit.
          if (error instanceof InPageCallTimeoutError) throw new SlackError('slack-file-read-failed');
          throw error;
        }
        if (result === null) {
          if (attempt < o.maxAttempts) continue;
          throw new SlackError('slack-file-read-failed');
        }
        // A download that ends anywhere but the file host went to the sign-in page.
        if (!allowed.includes(new URL(result.url).origin) || result.status === 401)
          throw new BrowserSignInNeededError();
        if (result.status === 404 || result.status === 410) throw new SlackError('slack-file-gone');
        if (result.status === 429) {
          pacer.throttled();
          if (attempt < o.maxAttempts) continue;
          throw new SlackError('slack-rate-paused');
        }
        if (result.status >= 500 || result.status === 0) {
          if (attempt < o.maxAttempts) continue;
          throw new SlackError('slack-file-read-failed');
        }
        if (result.status >= 400) throw new SlackApiRefusedError(`http_${result.status}`);
        pacer.succeeded();
        return result.bytes;
      }
    },
  };
}
