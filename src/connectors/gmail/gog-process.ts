/**
 * The gog process envelope shared by Brief's Gmail clients: spawning the
 * helper, handing it a fresh access token, classifying its failures, and the
 * 401-refresh and 429-backoff retries around one invocation (add-gmail-compose
 * task 2.1, moved out of gog-client.ts unchanged).
 *
 * The read client (`GogGmailClient`, gog-client.ts) and the draft writer each
 * hold a `GogRunner` with their own `flags`; the flags are what confine the
 * helper, so the runner itself knows nothing about which commands are allowed.
 * The token and child-environment rules are in `GogRunner.childEnv`'s doc
 * below; they hold for every runner.
 */

import { gmailOperation, safeGmailDiagnostic, type GmailFailureDiagnostic } from '../../shared/node/gmailDiagnostics';
import { spawnOwned as spawn } from '../../shared/node/ownedProcess';
import { SourceContractError } from '../../source/contract';
import { refreshIfNeeded, type FetchImpl, type GmailCredentials, type GmailTokens } from './auth.js';
import { gogProcessBudget } from './gogProcessBudget.js';
import { noteRunActivity } from '../../shared/node/runActivity';

// ─── errors ────────────────────────────────────────────────────────────────

export class GmailApiError extends Error {
  readonly status: number;
  readonly body: unknown;
  readonly gmailDiagnostic: GmailFailureDiagnostic;
  constructor(status: number, body: unknown, what: string, diagnostic?: GmailFailureDiagnostic) {
    super(`Gmail ${what} failed: ${errorMessageOf(body) ?? `HTTP ${status}`}`);
    this.name = 'GmailApiError';
    this.status = status;
    this.body = body;
    this.gmailDiagnostic = diagnostic ?? gmailFailureDiagnostic(what, { status, body }, 0);
  }
}

export class GmailNotFoundError extends GmailApiError {
  constructor(what: string, body: unknown, diagnostic?: GmailFailureDiagnostic) {
    super(404, body, what, diagnostic);
    this.name = 'GmailNotFoundError';
  }
}

/** Only genuine throttling, with safe response facts instead of raw provider output. */
export class GmailRateLimitError extends Error {
  readonly retryAfterMs: number;
  constructor(
    what: string,
    _detail?: string,
    readonly gmailDiagnostic?: GmailFailureDiagnostic,
  ) {
    super(`Gmail rate limit: gave up on ${gmailOperation(what)} after retries`);
    this.name = 'GmailRateLimitError';
    this.retryAfterMs = gmailDiagnostic?.retryAfterMs ?? 0;
  }
}
export class GmailTransientError extends Error {
  readonly retryAfterMs: number;
  constructor(readonly gmailDiagnostic: GmailFailureDiagnostic) {
    super(`Gmail temporarily unavailable during ${gmailDiagnostic.operation}`);
    this.name = 'GmailTransientError';
    this.retryAfterMs = gmailDiagnostic.retryAfterMs;
  }
}

/**
 * The helper isn't on disk (fresh clone with BRIEF_SKIP_GOG_INSTALL, a
 * download that 404'd, an Intel Mac with no pinned digest). Surfaced as its
 * own type so main can render "gog helper not installed" in Settings instead
 * of an opaque ENOENT.
 */
export class GogBinaryMissingError extends Error {
  readonly binaryPath: string;
  constructor(binaryPath: string) {
    super(
      `gog helper not found at ${binaryPath}. Run \`npm run install:gog\` (it is downloaded on npm install and pinned by sha256 in gog.lock.json).`,
    );
    this.name = 'GogBinaryMissingError';
    this.binaryPath = binaryPath;
  }
}

/** gog exited non-zero for a reason that is not an HTTP status we understand. */
export class GogProcessError extends Error {
  readonly exitCode: number | null;
  readonly stderr: string;
  constructor(
    what: string,
    exitCode: number | null,
    stderr: string,
    readonly gmailDiagnostic?: GmailFailureDiagnostic,
  ) {
    super(`gog ${what} exited ${exitCode ?? 'null'}: ${firstLine(stderr) || '(no stderr)'}`);
    this.name = 'GogProcessError';
    this.exitCode = exitCode;
    this.stderr = stderr;
  }
}

// ─── spawn seam ────────────────────────────────────────────────────────────

export interface GogRunResult {
  stdout: string;
  stderr: string;
  code: number | null;
  /** Set when the process could not be started at all (ENOENT, EACCES). */
  spawnError?: NodeJS.ErrnoException;
}

/**
 * DI seam. Production spawns the real binary; unit tests inject a function
 * and assert on the argv/env they were handed. `seeds/gog-fixture/gog-stub.sh`
 * exercises the REAL spawn path with no network.
 *
 * `stdin`, when given, is written to the child and the pipe closed; when
 * absent the child's stdin is not opened at all (every read command). A
 * message body travels this way (`--body-file -`), never as argv.
 */
export interface GogSpawnFn {
  (args: readonly string[], env: NodeJS.ProcessEnv, signal?: AbortSignal, stdin?: string): Promise<GogRunResult>;
}

export function defaultSpawn(binaryPath: string): GogSpawnFn {
  return (args, env, signal, stdin) =>
    new Promise<GogRunResult>((resolve) => {
      // Two literal calls, so each keeps its typed stdio tuple: stdin is
      // opened only when there is something to write.
      const options = { env, ...(signal ? { signal } : {}) };
      const child =
        stdin === undefined
          ? spawn(binaryPath, [...args], { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
          : spawn(binaryPath, [...args], { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
      if (stdin !== undefined && child.stdin) {
        // A child that exits (or never starts) before reading its input makes
        // the pipe fail with EPIPE; the exit code or spawn error already says
        // what happened, so the pipe's own error adds nothing.
        child.stdin.on('error', () => {});
        child.stdin.end(stdin, 'utf8');
      }
      // Collect BYTES and decode once at the end. Decoding each chunk as it
      // arrives corrupts every multi-byte character that straddles a chunk
      // boundary — and a `--full --body-format html` page of 25 messages is
      // far larger than one 64 KB chunk, so that silently peppered U+FFFD
      // through real message bodies on their way into body_md, the .md files
      // and the FTS index.
      const outChunks: Buffer[] = [];
      const errChunks: Buffer[] = [];
      let outBytes = 0,
        errBytes = 0;
      let spawnError: NodeJS.ErrnoException | undefined;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const stop = (code: string): void => {
        spawnError = Object.assign(new Error(code), { code });
        child.kill('SIGTERM');
        killTimer ??= setTimeout(() => child.kill('SIGKILL'), 1000);
        killTimer.unref();
      };
      const onAbort = (): void => stop('ABORT_ERR');
      signal?.addEventListener('abort', onAbort, { once: true });
      // File transfer output is tiny; attachment bytes go to --out, not these pipes.
      const timeout =
        args[0] === 'gmail' && args[1] === 'attachment' ? undefined : setTimeout(() => stop('GOG_TIMEOUT'), 120000);
      timeout?.unref();
      child.stdout.on('data', (c: Buffer) => {
        outBytes += c.length;
        if (outBytes > 32 * 1024 * 1024) stop('GOG_OUTPUT_LIMIT');
        else outChunks.push(c);
      });
      child.stderr.on('data', (c: Buffer) => {
        errBytes += c.length;
        if (errBytes > 1024 * 1024) stop('GOG_OUTPUT_LIMIT');
        else errChunks.push(c);
      });
      child.once('error', (err: NodeJS.ErrnoException) => {
        spawnError = err;
      });
      child.once('close', (code) => {
        if (timeout) clearTimeout(timeout);
        if (killTimer) clearTimeout(killTimer);
        signal?.removeEventListener('abort', onAbort);
        resolve({
          stdout: Buffer.concat(outChunks).toString('utf8'),
          stderr: Buffer.concat(errChunks).toString('utf8'),
          code,
          ...(spawnError ? { spawnError } : {}),
        });
      });
    });
}

// ─── failure classification ────────────────────────────────────────────────

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const RATE_LIMIT_REASON_RE = /^(user)?rateLimitExceeded$/i;

/**
 * Gmail throttles with 429 and ALSO with `403` + a `userRateLimitExceeded` /
 * `rateLimitExceeded` reason code. Those are retryable; `dailyLimitExceeded`
 * and every other 403 stay terminal. Reason codes only — the human message
 * ("Rate Limit Exceeded") is shared with dailyLimitExceeded.
 */
/**
 * Gmail's per-user quota refills on a ONE MINUTE boundary:
 *
 *   Google API error (403 rateLimitExceeded): Quota exceeded for quota metric
 *   'Total Query Cost' and limit 'Units per minute per user'
 *
 * The generic exponential backoff caps at 30s and gives up after 5 attempts,
 * which totals ~31s — it quits just before the bucket would have refilled,
 * and every fast retry in between spends more of the quota it is waiting on.
 * When the error names a per-minute limit, wait out the whole window instead.
 */
/**
 * Deliberately NOT `rateLimitExceeded`. Google reuses that reason code for two
 * different things:
 *
 *   "Too many concurrent requests for user."   -> concurrency cap, clears in ms
 *   "Quota exceeded ... Units per minute ..."  -> quota cap, clears on the minute
 *
 * Only the second one justifies a 60s wait. Matching the shared reason code
 * would park a backfill for a minute on a transient concurrency blip, which is
 * exactly what GOG_FETCH_CONCURRENCY already handles in milliseconds. Match the
 * quota wording instead.
 */
const PER_MINUTE_QUOTA_RE = /units per minute|quota exceeded for quota metric|total query cost/i;
export const QUOTA_WINDOW_MS = 60_000;

export function isPerMinuteQuotaError(body: unknown): boolean {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  return PER_MINUTE_QUOTA_RE.test(text);
}

/** Closed diagnostic vocabulary: never return provider text or identifiers. */
export function sourceFailureReason(body: unknown): string {
  const text = typeof body === 'string' ? body : JSON.stringify(body ?? '');
  if (/userRateLimitExceeded|rateLimitExceeded|User-rate limit exceeded|Rate Limit Exceeded/i.test(text))
    return 'rate-limit';
  if (/insufficientPermissions|insufficient authentication scopes/i.test(text)) return 'missing-scope';
  if (/accessNotConfigured|SERVICE_DISABLED|has not been used in project/i.test(text)) return 'api-disabled';
  if (/domainPolicy|domain policy/i.test(text)) return 'domain-policy';
  if (/forbidden|PERMISSION_DENIED/i.test(text)) return 'permission-denied';
  return 'unclassified';
}

export function isRateLimited(status: number, body: unknown): boolean {
  if (RETRYABLE_STATUS.has(status)) return true;
  if (status !== 403) return false;
  // gog can render Google's reason as stderr prose or an error.message without
  // error.errors. Both must retain quota retries; a generic 403 must not.
  if (sourceFailureReason(body) === 'rate-limit') return true;
  if (!body || typeof body !== 'object') return false;
  const err = (body as { error?: { errors?: Array<{ reason?: string }> } }).error;
  if (!err || typeof err !== 'object') return false;
  return (
    Array.isArray(err.errors) &&
    err.errors.some((e) => typeof e?.reason === 'string' && RATE_LIMIT_REASON_RE.test(e.reason))
  );
}

/**
 * Upper bound on an honored `Retry-After`. Google's real values are seconds;
 * a hostile or clock-skewed HTTP-date must not park a detached backfill for
 * hours.
 */
export const MAX_RETRY_AFTER_MS = 60_000;

/** `Retry-After` seconds or HTTP-date → ms (0 when absent/unparseable), clamped. */
export function parseRetryAfter(value: string | number | null | undefined, nowMs: number = Date.now()): number {
  if (value === null || value === undefined || value === '') return 0;
  const secs = Number(value);
  if (Number.isFinite(secs) && secs >= 0) return Math.min(Math.round(secs * 1000), MAX_RETRY_AFTER_MS);
  const date = Date.parse(String(value));
  if (Number.isFinite(date)) return Math.min(Math.max(0, date - nowMs), MAX_RETRY_AFTER_MS);
  return 0;
}

/**
 * Google's canonical-code names, as they appear in `error.status` when gog
 * passes the API's error envelope through verbatim.
 */
const STATUS_NAME_TO_HTTP: Record<string, number> = {
  UNAUTHENTICATED: 401,
  PERMISSION_DENIED: 403,
  NOT_FOUND: 404,
  RESOURCE_EXHAUSTED: 429,
  UNAVAILABLE: 503,
  INTERNAL: 500,
  DEADLINE_EXCEEDED: 504,
};

/**
 * gog's DOCUMENTED process exit codes, straight from `gog schema --json`
 * (`automation.exit_codes`, schema_version 1, verified against v0.40.0).
 *
 * This is a far stronger signal than scraping prose out of stderr: it is a
 * stable, machine-readable part of the CLI's contract, and it survives any
 * rewording of the human-facing error text. Mapped onto the HTTP statuses the
 * rest of this client already reasons about.
 *
 * Omitted on purpose: ok(0) and empty_results(3) are not failures; usage(2),
 * config(10), orphaned(11) and cancelled(130) are not API errors, so they
 * fall through to status 0 → GogProcessError, which is the honest answer.
 */
const EXIT_CODE_TO_HTTP: Record<number, number> = {
  4: 401, // auth_required
  5: 404, // not_found
  6: 403, // permission_denied
  7: 429, // rate_limited
  8: 503, // retryable
};

export interface GogFailure {
  /** Best-effort HTTP status; 0 when the failure was not an API error at all. */
  status: number;
  /** Parsed error body when gog emitted one, else the raw text. */
  body: unknown;
  retryAfterMs: number;
  /**
   * gog's raw process exit code, carried through for diagnosis. The mapped
   * `status` loses which code produced it, and 7 (rate_limited) vs 8
   * (generic retryable) vs a text-regex guess are very different stories.
   */
  exitCode: number | null;
  /** Byte counts, so "gog printed nothing" is distinguishable in a log. */
  stdoutLen: number;
  stderrLen: number;
}

/**
 * Turn a non-zero gog exit into an HTTP-shaped failure.
 *
 * gogcli's error rendering is not pinned by its generated docs, so this reads
 * three sources in decreasing order of trust: a JSON error envelope on
 * stdout, the same on stderr, then a regex over the combined text. Anything
 * it cannot classify comes back as status 0 → GogProcessError, which is the
 * honest answer ("the helper failed") rather than a fabricated status.
 */
/**
 * Render only allowlisted transport facts. Raw provider text stays local;
 * HTTP status and helper exit distinguish throttling from server failures.
 */
export function describeFailure(f: {
  status: number;
  body: unknown;
  exitCode?: number | null;
  stdoutLen?: number;
  stderrLen?: number;
}): string {
  return JSON.stringify(gmailFailureDiagnostic('unknown', f, 0));
}

function gmailFailureDiagnostic(
  what: string,
  failure: { status: number; body: unknown; exitCode?: number | null; retryAfterMs?: number },
  attempts: number,
): GmailFailureDiagnostic {
  const text = typeof failure.body === 'string' ? failure.body : JSON.stringify(failure.body ?? '');
  const reason =
    failure.status >= 500
      ? 'server-error'
      : /dailyLimitExceeded/i.test(text)
        ? 'daily-limit'
        : /too many concurrent|concurrent requests/i.test(text)
          ? 'concurrency-limit'
          : isPerMinuteQuotaError(failure.body)
            ? 'per-minute-quota'
            : failure.status === 429
              ? 'rate-limit'
              : sourceFailureReason(failure.body);
  return (
    safeGmailDiagnostic({
      status: failure.status,
      exitCode: failure.exitCode ?? null,
      operation: gmailOperation(what),
      reason,
      attempts: Math.min(64, attempts),
      retryAfterMs: failure.retryAfterMs ?? 0,
    }) ?? {
      status: 0,
      exitCode: null,
      operation: gmailOperation(what),
      reason: 'unclassified',
      attempts: Math.min(64, attempts),
      retryAfterMs: 0,
    }
  );
}

export function classifyGogFailure(res: GogRunResult, nowMs: number = Date.now()): GogFailure {
  const parsed = tryParseJson(res.stdout) ?? tryParseJson(res.stderr);
  let status = 0;
  let body: unknown = parsed ?? `${res.stdout}\n${res.stderr}`.trim();
  let retryAfterMs = 0;

  if (parsed && typeof parsed === 'object') {
    const err = (parsed as { error?: unknown }).error;
    const envelope = (err && typeof err === 'object' ? err : parsed) as {
      code?: unknown;
      status?: unknown;
      retryAfter?: unknown;
      retry_after?: unknown;
    };
    if (typeof envelope.code === 'number' && envelope.code >= 100 && envelope.code < 600) {
      status = envelope.code;
    } else if (typeof envelope.status === 'string' && STATUS_NAME_TO_HTTP[envelope.status] !== undefined) {
      status = STATUS_NAME_TO_HTTP[envelope.status] as number;
    }
    const ra = envelope.retryAfter ?? envelope.retry_after;
    if (typeof ra === 'string' || typeof ra === 'number') retryAfterMs = parseRetryAfter(ra, nowMs);
    if (err !== undefined) body = parsed;
  }

  // Documented exit code beats scraping prose. Only consulted when the JSON
  // envelope did not already carry a specific HTTP status, since the envelope
  // is more precise (it distinguishes 500 from 503; exit 8 cannot).
  if (status === 0 && res.code !== null) {
    const mapped = EXIT_CODE_TO_HTTP[res.code];
    if (mapped !== undefined) status = mapped;
  }

  if (status === 0) {
    const text = `${res.stdout}\n${res.stderr}`;
    // "HTTP 429", "status: 404", "googleapi: Error 403:" — all real shapes.
    const m = /(?:HTTP|status(?:\s*code)?|Error)\D{0,3}(\d{3})\b/i.exec(text);
    const code = m?.[1] !== undefined ? Number(m[1]) : NaN;
    if (Number.isFinite(code) && code >= 400 && code < 600) status = code;
    else if (/\bNOT_FOUND\b/.test(text)) status = 404;
    else if (/\bRESOURCE_EXHAUSTED\b|rate ?limit/i.test(text)) status = 429;
    else if (/\bUNAUTHENTICATED\b|invalid[_ ]credentials|token (?:is )?expired/i.test(text)) status = 401;
  }

  return {
    status,
    body,
    retryAfterMs,
    exitCode: res.code,
    stdoutLen: res.stdout.length,
    stderrLen: res.stderr.length,
  };
}

function tryParseJson(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    // gog writes human output to stderr and JSON to stdout, but a stray
    // banner line on stdout would break a whole-string parse. Fall back to
    // the last balanced-looking line, which is where the JSON document lands.
    for (const line of trimmed.split('\n').reverse()) {
      const s = line.trim();
      if (s.startsWith('{') || s.startsWith('[')) {
        try {
          return JSON.parse(s) as unknown;
        } catch {
          // keep scanning
        }
      }
    }
    return null;
  }
}

// ─── runner ────────────────────────────────────────────────────────────────

export interface GogRunnerOptions {
  credentials: GmailCredentials;
  tokens: GmailTokens;
  /** Absolute path to the gog binary — see resolveGogBinaryPath() in main. */
  binaryPath: string;
  /**
   * gogcli config/data/state/cache root. Points at a Brief-owned directory so
   * the helper never touches the user's real ~/.config/gogcli.
   */
  gogHome: string;
  /** Only used for the OAuth token endpoint (auth.ts); gog never sees it. */
  fetchImpl?: FetchImpl;
  /** Called whenever a refresh produced new tokens (main persists them). */
  onTokens?: ((t: GmailTokens) => void) | undefined;
  spawnFn?: GogSpawnFn;
  signal?: AbortSignal;
  nowMs?: () => number;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  baseBackoffMs?: number;
  /** Test seam for auth.ts. */
  tokenUrl?: string;
  /** Appended after every command: the policy that confines this runner's helper. */
  flags: readonly string[];
  /**
   * Called right before every spawn, the first and each retry, after the token step (add-gmail-compose D10): the
   * read client throws here while compose holds the account, which ends the run with no spawn. The writer passes
   * none.
   */
  beforeSpawn?: (() => void) | undefined;
}

/** Auth + retry envelope around gog invocations, for one account's tokens. */
export class GogRunner {
  private tokens: GmailTokens;
  private readonly credentials: GmailCredentials;
  private readonly binaryPath: string;
  private readonly gogHome: string;
  private readonly fetchImpl: FetchImpl;
  private readonly onTokens: ((t: GmailTokens) => void) | undefined;
  private readonly spawnFn: GogSpawnFn;
  private readonly signal: AbortSignal | undefined;
  private readonly nowMs: () => number;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;
  readonly maxRetries: number;
  private readonly baseBackoffMs: number;
  private readonly tokenUrl: string | undefined;
  private readonly flags: readonly string[];
  private readonly beforeSpawn: (() => void) | undefined;
  private refreshing: Promise<string> | undefined;

  constructor(opts: GogRunnerOptions) {
    this.tokens = opts.tokens;
    this.credentials = opts.credentials;
    this.binaryPath = opts.binaryPath;
    this.gogHome = opts.gogHome;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.onTokens = opts.onTokens;
    this.spawnFn = opts.spawnFn ?? defaultSpawn(opts.binaryPath);
    this.signal = opts.signal;
    this.nowMs = opts.nowMs ?? Date.now;
    this.sleep = opts.sleep;
    this.maxRetries = opts.maxRetries ?? 5;
    this.baseBackoffMs = opts.baseBackoffMs ?? 1000;
    this.tokenUrl = opts.tokenUrl;
    this.flags = opts.flags;
    this.beforeSpawn = opts.beforeSpawn;
  }

  get currentTokens(): GmailTokens {
    return this.tokens;
  }

  /**
   * Refresh if the access token is (nearly) expired. Throws
   * GmailAuthRevokedError on invalid_grant — terminal, never retried.
   */
  async ensureFreshToken(force = false): Promise<string> {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this.refreshToken(force);
    try {
      return await this.refreshing;
    } finally {
      this.refreshing = undefined;
    }
  }
  private async refreshToken(force: boolean): Promise<string> {
    const before = this.tokens;
    const next = await refreshIfNeeded(
      force ? { ...before, expiresAtMs: 0 } : before,
      this.credentials,
      this.fetchImpl,
      this.nowMs(),
      ...(this.tokenUrl ? [this.tokenUrl] : []),
    );
    if (next !== before) {
      this.tokens = next;
      this.onTokens?.(next);
    }
    return this.tokens.accessToken;
  }

  /**
   * Wait `ms`, or reject when `signal` aborts first. Public so a caller that
   * coordinates retries across several invocations (`noRetry` fan-outs) waits
   * on the same clock as `run`.
   */
  async waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    // Settings says why an import is quiet; the next committed page clears it (show-import-progress D5).
    noteRunActivity({ slowReason: 'provider-pacing' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: () => void = () => {};
    try {
      const delay = this.sleep
        ? this.sleep(ms)
        : new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms);
          });
      await Promise.race([
        delay,
        new Promise<never>((_, reject) => {
          onAbort = () => reject(signal?.reason ?? new Error('cancelled'));
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** Exponential backoff for retry `attempt`, capped at 30 s. */
  backoff(attempt: number): number {
    return Math.min(this.baseBackoffMs * 2 ** attempt, 30_000);
  }

  /**
   * Auth + retry envelope around one gog invocation. Resolves with the parsed
   * JSON document gog wrote to stdout.
   *
   * `noRetry` stops the 429 backoff only. A 401 still refreshes the token and
   * runs the command once more unless `reinvokeOnUnauthorized` is false: a
   * command that is not safe to repeat (sending, creating a draft) must not
   * run twice, because a 401 classified from gog's text does not prove the
   * first run did nothing. It then throws the 401 after one spawn.
   */
  async run(
    commandArgs: readonly string[],
    what: string,
    opts: {
      noRetry?: boolean;
      strict?: boolean;
      signal?: AbortSignal;
      stdin?: string;
      reinvokeOnUnauthorized?: boolean;
    } = {},
  ): Promise<unknown> {
    const signal = opts.signal ?? this.signal;
    const operation = gmailOperation(what, commandArgs);
    let refreshedOnce = false;
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const token = await this.ensureFreshToken();
      // One of the worker's gog process slots, held for this spawn only (gogProcessBudget.ts).
      const release = await gogProcessBudget().acquire(signal);
      let res: GogRunResult;
      try {
        // Checked last, with nothing awaited between it and the spawn, so a hold set meanwhile stops this one.
        this.beforeSpawn?.();
        const args = [...commandArgs, ...this.flags];
        const env = this.childEnv(token);
        res = await (opts.stdin === undefined
          ? this.spawnFn(args, env, signal)
          : this.spawnFn(args, env, signal, opts.stdin));
      } finally {
        release();
      }

      signal?.throwIfAborted();
      if (res.spawnError) {
        if (res.spawnError.code === 'ENOENT') throw new GogBinaryMissingError(this.binaryPath);
        throw new GogProcessError(
          what,
          null,
          res.spawnError.message,
          gmailFailureDiagnostic(operation, { status: 0, body: null }, attempt + 1),
        );
      }

      if (res.code === 0) {
        let parsed: unknown;
        if (opts.strict) {
          try {
            parsed = JSON.parse(res.stdout);
          } catch {
            throw new SourceContractError('invalid-gog-json');
          }
        } else parsed = tryParseJson(res.stdout);
        if (parsed === null) {
          throw new GmailApiError(200, res.stdout.slice(0, 200), `${what} (unparseable JSON on stdout)`);
        }
        return parsed;
      }

      const failure = classifyGogFailure(res, this.nowMs());

      // 1. 401 → refresh once, then re-invoke. gog holds a static token.
      if (failure.status === 401 && !refreshedOnce && opts.reinvokeOnUnauthorized !== false) {
        refreshedOnce = true;
        if (this.tokens.accessToken === token) await this.ensureFreshToken(true);
        continue;
      }
      if (failure.status === 404)
        throw new GmailNotFoundError(what, failure.body, gmailFailureDiagnostic(operation, failure, attempt + 1));

      // 2. 429 / Retry-After backoff.
      if (isRateLimited(failure.status, failure.body)) {
        if (opts.noRetry || attempt >= this.maxRetries) {
          const diagnostic = gmailFailureDiagnostic(operation, failure, attempt + 1);
          const err = new GmailApiError(failure.status, failure.body, what, diagnostic);
          (err as GmailApiError & { retryAfterMs?: number }).retryAfterMs = failure.retryAfterMs;
          if (opts.noRetry) throw err;
          throw failure.status >= 500
            ? new GmailTransientError(diagnostic)
            : new GmailRateLimitError(what, undefined, diagnostic);
        }
        // A per-minute quota needs a per-minute wait; the exponential curve
        // caps at 30s and would give up inside the window.
        const wait =
          failure.retryAfterMs > 0
            ? failure.retryAfterMs
            : isPerMinuteQuotaError(failure.body)
              ? Math.max(QUOTA_WINDOW_MS, this.backoff(attempt))
              : this.backoff(attempt);
        await this.waitForRetry(wait, signal);
        continue;
      }

      if (failure.status === 0)
        throw new GogProcessError(
          what,
          res.code,
          res.stderr || res.stdout,
          gmailFailureDiagnostic(operation, failure, attempt + 1),
        );
      throw new GmailApiError(
        failure.status,
        failure.body,
        what,
        gmailFailureDiagnostic(operation, failure, attempt + 1),
      );
    }
  }

  /**
   * The spawned child's complete environment. Two rules:
   *   • the access token travels HERE, never in argv (macOS lets any same-user
   *     process read argv, but not another process's environment);
   *   • nothing else of Brief's own env comes along — no ANTHROPIC_API_KEY, no
   *     BRIEF_GMAIL_OAUTH_CLIENT_SECRET.
   */
  private childEnv(accessToken: string): NodeJS.ProcessEnv {
    return {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: process.env.HOME ?? '',
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      LANG: process.env.LANG ?? 'en_US.UTF-8',
      NO_COLOR: '1',
      // Brief-owned config/state root: gog must never read the user's real
      // ~/.config/gogcli, and must never fall back to a stored account.
      GOG_HOME: this.gogHome,
      GOG_ACCESS_TOKEN: accessToken,
    };
  }
}

/**
 * Invariant helper for the security test: no argument Brief builds may ever
 * contain an access token. Exported so the assertion lives next to the rule.
 */
export function gogArgsNeverCarryToken(args: readonly string[], token: string): boolean {
  return !args.some((a) => a.includes(token) || /^--access-token/.test(a));
}

function errorMessageOf(body: unknown): string | null {
  if (!body || typeof body !== 'object') return typeof body === 'string' && body.length > 0 ? firstLine(body) : null;
  const err = (body as { error?: { message?: unknown } }).error;
  if (err && typeof err === 'object' && typeof err.message === 'string') return err.message;
  const msg = (body as { message?: unknown }).message;
  return typeof msg === 'string' ? msg : null;
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.slice(0, 300) ?? '';
}
