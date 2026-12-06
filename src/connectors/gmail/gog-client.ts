/**
 * GogGmailClient — Gmail reads through the `gog` helper binary (gogcli),
 * replacing the hand-rolled REST + multipart-MIME client that shipped in
 * Inc 12.
 *
 * Why: the old client asked Google for `format=metadata`, so `payload.parts`
 * never came back and every row stored Google's ~200-char `snippet` as its
 * body (measured on the live DB: 212 rows, max body length 201, zero
 * newlines). gogcli does the fetch AND the MIME walk; Brief stops owning a
 * MIME parser.
 *
 *   ┌ Brief owns ───────────────┐   ┌ gog owns ──────────────────────┐
 *   │ auth.ts: PKCE loopback,   │   │ HTTP, retries at the wire level │
 *   │ gmail.readonly scope,     │──▶│ MIME decode, Gmail API shapes   │
 *   │ safeStorage token file,   │   │                                 │
 *   │ 7-day refresh expiry      │   │                                 │
 *   └───────────────────────────┘   └─────────────────────────────────┘
 *
 * gogcli is deliberately NOT allowed to own consent or token storage: its own
 * `auth add` escalates to gmail.modify and parks tokens in a keyring outside
 * Brief's signature boundary. Brief mints the access token and hands gog a
 * short-lived copy per invocation.
 *
 * ── How the token reaches gog ────────────────────────────────────────────
 * Through the `GOG_ACCESS_TOKEN` environment variable of the spawned child,
 * NEVER as an `--access-token=…` argv flag. On macOS any same-user process
 * can read another process's argv (`ps -ww -o args`) but cannot read its
 * environment (`ps -E` is root-only). A token on the command line would be
 * world-readable to every process the user runs; in the environment it is
 * not. `gogArgsNeverCarryToken()` and a unit test lock this in.
 *
 * The child also gets a deliberately minimal env — PATH/HOME/TMPDIR/LANG plus
 * GOG_HOME and the token. Brief's own process env holds ANTHROPIC_API_KEY and
 * the Google client secret; none of that has any business inside a helper.
 * GOG_HOME points at a Brief-owned state directory so gog never reads or
 * writes the user's real ~/.config/gogcli, and so a gog invocation can never
 * fall back onto some other account's stored refresh token.
 *
 * ── Hardening flags ──────────────────────────────────────────────────────
 * Every invocation carries `--readonly --gmail-no-send --no-input` plus
 * `--enable-commands-exact=<GOG_ENABLED_COMMANDS>`, so the helper is confined
 * to the three read commands below even if a future edit passes it something
 * else. `--wrap-untrusted` is deliberately NOT set: it would inject
 * untrusted-content markers into the bytes we persist as `ConnectorContent.body`,
 * and that field is contractually the raw source body. Wrapping belongs at
 * prompt-construction time (src/briefs/worker.ts), not at ingest.
 *
 * ── The three behaviors inherited from the deleted client.ts ─────────────
 * 1. 401 → refresh once via auth.ts, then re-invoke. gog holds a static
 *    access token with no refresh token, so a mid-backfill expiry is a 401 it
 *    cannot recover from on its own. `run()` owns that. A refresh that fails
 *    with invalid_grant throws GmailAuthRevokedError straight out — there is
 *    NO retry loop around the token endpoint (CLAUDE.md carry-over).
 * 2. 429 / Retry-After backoff, and a conservative fan-out. The 2026-09-10
 *    probe had Google rate-limit 29 of 51 parts in a 50-wide batch — a
 *    per-user *concurrency* cap. gogcli exposes no read-batch endpoint, so
 *    the cap now applies to how many gog processes run at once:
 *    GOG_FETCH_CONCURRENCY = 10, with per-id re-batching after a backoff.
 * 3. GmailHistoryExpiredError still exists and is still thrown by
 *    listHistory() on a 404 — connector.ts branches on it for the
 *    history-expired → full-rebackfill path.
 */

import { isAbsolute } from 'node:path';
import { GOG_FETCH_CONCURRENCY } from './gogProcessBudget.js';
import { validateGmailResource, type GmailSourceMessage } from './source-mapper';
import { requireSource } from '../../source/contract';
import type { GmailTokens } from './auth.js';
import type { GmailPart } from './mime.js';
import type { GmailMessage } from './message.js';
import { createMutedThreadReader, type MutedThreadPage } from './mute-reader.js';
import {
  describeFailure,
  GmailApiError,
  GmailNotFoundError,
  GmailRateLimitError,
  GogProcessError,
  GogRunner,
  isRateLimited,
  sourceFailureReason,
  type GogRunnerOptions,
} from './gog-process.js';

// The spawn seam, the error classes and the failure classification live in
// gog-process.ts (shared with the draft writer); importers keep reaching them here.
export {
  classifyGogFailure,
  describeFailure,
  GmailApiError,
  GmailNotFoundError,
  GmailRateLimitError,
  GogBinaryMissingError,
  GogProcessError,
  gogArgsNeverCarryToken,
  isPerMinuteQuotaError,
  isRateLimited,
  MAX_RETRY_AFTER_MS,
  parseRetryAfter,
  QUOTA_WINDOW_MS,
  sourceFailureReason,
  type GogFailure,
  type GogRunResult,
  type GogSpawnFn,
} from './gog-process.js';

/**
 * Exact gog commands Brief is allowed to run, in `--enable-commands-exact`
 * dot-path spelling. Parent commands do not enable children, so this list is
 * the complete read surface.
 *
 * `api.call` is NOT sufficient on its own. Every Discovery method reached
 * through it needs its own policy entry, spelled `api.<service>.<method>` and
 * LOWERCASED (`users.getProfile` -> `api.gmail.users.getprofile`). Without it
 * gog exits 2 with:
 *
 *   Discovery method "gmail.users.getProfile" requires explicit
 *   command-policy permission; add "api.gmail.users.getprofile"
 *   to --enable-commands
 *
 * which is what the first real-account backfill hit (2026-09-11). Every entry
 * below is verified against the v0.40.0 binary, not inferred: run the command
 * under `--enable-commands-exact` and check that it reaches the API (auth
 * failure) rather than being refused by the policy.
 *
 * Verify against a new gogcli with `gog schema --json` before bumping
 * gog.lock.json — a renamed subcommand fails every call, loudly, at the first
 * backfill rather than silently.
 */
export const GOG_ENABLED_COMMANDS = [
  // Backfill: a page of complete messages in one process.
  'gmail.messages.search',
  // History deltas, where search cannot address a message by id.
  'gmail.raw',
  // The generic Discovery bridge, plus the read methods reached through it.
  'api.call',
  'api.gmail.users.getprofile',
  'api.gmail.users.history.list',
  'api.gmail.users.messages.list',
  'api.gmail.users.threads.list',
  'gmail.attachment',
] as const;

/**
 * `gmail messages search --max`.
 *
 * NOT Gmail's list cap of 500, which is what this was set to first and what
 * made the initial real-account backfill fail on every run with gog exit 7
 * (rate_limited) and no API error text to explain it.
 *
 * The cap that matters is quota, not list size. `--full` means every result
 * costs a `messages.get`, and Gmail budgets ~250 quota units per second per
 * user at 5 units per get. One page of 500 is ~2500 units in a burst:
 *
 *     500 results x 5 units = 2500   >>  250 units/sec   -> 429
 *      25 results x 5 units =  125   <   250 units/sec   -> fine
 *
 * This is the same lesson as GMAIL_BATCH_SIZE 50 -> 10 from the 2026-09-10
 * probe (CLAUDE.md carry-over: "Gmail batch size stays small"), relocated —
 * the multipart batch endpoint went away with client.ts, but the per-user
 * quota it was tripping did not.
 *
 * GOG_FETCH_CONCURRENCY does not help here: that bounds how many gog
 * PROCESSES run at once, and this is one process asking for 500 messages.
 * Raise only with a fresh probe against a real account.
 */
export const GOG_SEARCH_PAGE_SIZE = 25;

/**
 * How many `gog` processes may be in flight at once. This is the direct
 * descendant of GMAIL_BATCH_SIZE = 10: the constraint it encodes (Google's
 * per-user concurrency cap, observed as 29/51 parts failing at 50) did not go
 * away when the multipart batch endpoint did. Raise only with a fresh probe.
 * It is also the backfill worker's gog process budget, shared by every Gmail
 * account's runs (gogProcessBudget.ts), so it lives there.
 */
export { GOG_FETCH_CONCURRENCY };

/** Gmail message ids are hex-ish tokens; anything else never came from Google. */
const GMAIL_ID_RE = /^[A-Za-z0-9_-]+$/;

/** history.list with a startHistoryId Google no longer has → full resync needed. */
export class GmailHistoryExpiredError extends Error {
  constructor() {
    super('Gmail history id is stale; full resync required');
    this.name = 'GmailHistoryExpiredError';
  }
}

// ─── API response shapes (unchanged from the REST client) ──────────────────

export interface GmailProfile {
  emailAddress: string;
  messagesTotal?: number;
  threadsTotal?: number;
  historyId: string;
}
export interface GmailMessageRef {
  id: string;
  threadId: string;
}
export interface GmailSearchPage {
  messages: GmailMessage[];
  nextPageToken?: string;
}
export interface GmailHistoryRecord {
  id: string;
  messagesAdded?: Array<{ message: GmailMessageRef }>;
  messagesDeleted?: Array<{ message: GmailMessageRef }>;
}
export interface GmailHistoryResult {
  history: GmailHistoryRecord[];
  historyId: string;
  nextPageToken?: string;
}

// ─── gog output normalization ──────────────────────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * `gog --json` may wrap the API result in an envelope (that is what
 * `--results-only` strips). We cannot use `--results-only` because
 * `nextPageToken` lives in the envelope, so unwrap by probing for a field the
 * caller expects.
 */
function unwrap(parsed: unknown, probe: string): Record<string, unknown> | null {
  if (!isRecord(parsed)) return null;
  if (probe in parsed) return parsed;
  for (const key of ['result', 'data', 'response']) {
    const inner = parsed[key];
    if (isRecord(inner) && probe in inner) return inner;
  }
  return parsed;
}

function firstString(rec: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return undefined;
}

/**
 * Fold whatever gog hands back for one message into the Gmail
 * `Users.Messages.Get` resource shape, so message-mapper.ts + mime.ts have
 * exactly ONE code path.
 *
 * Two inputs are accepted on purpose:
 *   • the lossless API resource (`gog gmail raw`, `gog api call`) — has
 *     `payload`, used as-is;
 *   • a flattened row (`gog gmail messages search --full`), whose exact field
 *     names gogcli's generated docs do not pin — synthesized into a payload
 *     with real headers and one text part.
 *
 * Anything genuinely unrecognizable returns null and the caller drops the row
 * rather than indexing a `gmail:undefined`.
 */
export function normalizeGogMessage(raw: unknown): GmailMessage | null {
  if (!isRecord(raw)) return null;
  const rec = unwrap(raw, 'id') ?? raw;
  const id = firstString(rec, ['id', 'messageId', 'message_id']);
  if (!id) return null;

  const threadId = firstString(rec, ['threadId', 'thread_id']) ?? id;
  const snippet = typeof rec.snippet === 'string' ? rec.snippet : undefined;
  const historyId = firstString(rec, ['historyId', 'history_id']);
  const labelIds = Array.isArray(rec.labelIds)
    ? rec.labelIds.filter((l): l is string => typeof l === 'string')
    : undefined;
  const internalDate = internalDateOf(rec);

  const payload = isRecord(rec.payload) ? (rec.payload as GmailPart) : synthesizePayload(rec);

  return {
    id,
    threadId,
    ...(labelIds ? { labelIds } : {}),
    ...(snippet !== undefined ? { snippet } : {}),
    ...(historyId !== undefined ? { historyId } : {}),
    ...(internalDate !== undefined ? { internalDate } : {}),
    ...(payload ? { payload } : {}),
  };
}

function internalDateOf(rec: Record<string, unknown>): string | undefined {
  const raw = rec.internalDate ?? rec.internal_date;
  if (typeof raw === 'string' && raw.length > 0) return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  // Flattened rows carry an ISO date instead of Gmail's epoch-ms string.
  const iso = firstString(rec, ['date', 'receivedAt', 'received_at']);
  if (iso) {
    const t = Date.parse(iso);
    if (Number.isFinite(t)) return String(t);
  }
  return undefined;
}

/**
 * Build a payload out of a flattened gog row. The synthesized part is marked
 * text/html when gog gave us HTML, text/plain otherwise, so selectBody()
 * applies its normal preference and the stored body stays raw.
 */
function synthesizePayload(rec: Record<string, unknown>): GmailPart | undefined {
  const headers: Array<{ name: string; value: string }> = [];
  const push = (name: string, keys: readonly string[]): void => {
    const v = headerish(rec, keys);
    if (v !== undefined) headers.push({ name, value: v });
  };
  push('From', ['from', 'sender']);
  push('To', ['to', 'recipients']);
  push('Cc', ['cc']);
  push('Subject', ['subject', 'title']);
  push('Date', ['date', 'receivedAt', 'received_at']);
  push('Message-ID', ['messageIdHeader', 'message_id_header', 'rfc822MessageId']);

  const html = firstString(rec, ['bodyHtml', 'body_html', 'html']);
  const plain = firstString(rec, ['bodyText', 'body_text', 'text']);
  // `body` alone is ambiguous; --body-format decides what gog put there. Look
  // at the bytes rather than trusting a field name.
  const generic = firstString(rec, ['body']);
  const genericIsHtml = generic !== undefined && /<[a-z!/][^>]*>/i.test(generic);

  const chosen = html ?? (genericIsHtml ? generic : undefined) ?? plain ?? generic;
  if (headers.length === 0 && chosen === undefined) return undefined;

  const mimeType =
    chosen !== undefined && chosen === (html ?? (genericIsHtml ? generic : undefined)) ? 'text/html' : 'text/plain';

  return {
    mimeType: 'multipart/alternative',
    headers,
    ...(chosen !== undefined
      ? {
          parts: [
            {
              mimeType,
              filename: '',
              body: { data: Buffer.from(chosen, 'utf8').toString('base64url'), size: chosen.length },
            },
          ],
        }
      : {}),
  };
}

/** Address-ish fields may arrive as a string or as an array of strings/objects. */
function headerish(rec: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === 'string' && v.length > 0) return v;
    if (Array.isArray(v)) {
      const parts = v
        .map((e) => {
          if (typeof e === 'string') return e;
          if (isRecord(e)) {
            const email = firstString(e, ['email', 'address']);
            const name = firstString(e, ['name', 'displayName']);
            if (email && name) return `"${name}" <${email}>`;
            return email ?? name;
          }
          return undefined;
        })
        .filter((s): s is string => typeof s === 'string' && s.length > 0);
      if (parts.length > 0) return parts.join(', ');
    }
    if (isRecord(v)) {
      const email = firstString(v, ['email', 'address']);
      const name = firstString(v, ['name', 'displayName']);
      if (email && name) return `"${name}" <${email}>`;
      if (email ?? name) return (email ?? name) as string;
    }
  }
  return undefined;
}

/** Pull the message array out of a search page, whatever gog called it. */
export function extractSearchPage(parsed: unknown): GmailSearchPage {
  if (Array.isArray(parsed)) {
    return { messages: parsed.map(normalizeGogMessage).filter((m): m is GmailMessage => m !== null) };
  }
  const rec = isRecord(parsed) ? parsed : null;
  if (!rec) return { messages: [] };
  let arr: unknown[] | null = null;
  for (const key of ['messages', 'results', 'items', 'data']) {
    const v = rec[key];
    if (Array.isArray(v)) {
      arr = v;
      break;
    }
  }
  if (!arr) {
    for (const key of ['result', 'data', 'response']) {
      const inner = rec[key];
      if (isRecord(inner)) {
        for (const k2 of ['messages', 'results', 'items']) {
          const v = inner[k2];
          if (Array.isArray(v)) {
            arr = v;
            break;
          }
        }
      }
      if (arr) break;
    }
  }
  const next = firstString(rec, ['nextPageToken', 'next_page_token', 'nextCursor', 'next_cursor', 'cursor']);
  return {
    messages: (arr ?? []).map(normalizeGogMessage).filter((m): m is GmailMessage => m !== null),
    ...(next ? { nextPageToken: next } : {}),
  };
}

// ─── client ────────────────────────────────────────────────────────────────

export interface GogGmailClientOptions extends Omit<GogRunnerOptions, 'flags'> {
  concurrency?: number;
}

export class GogGmailClient {
  private readonly runner: GogRunner;
  private readonly signal: AbortSignal | undefined;
  readonly concurrency: number;

  constructor(opts: GogGmailClientOptions) {
    const { concurrency, ...runnerOpts } = opts;
    this.runner = new GogRunner({ ...runnerOpts, flags: GLOBAL_FLAGS });
    this.signal = opts.signal;
    this.concurrency = concurrency ?? GOG_FETCH_CONCURRENCY;
  }

  get currentTokens(): GmailTokens {
    return this.runner.currentTokens;
  }

  /**
   * Refresh if the access token is (nearly) expired. Throws
   * GmailAuthRevokedError on invalid_grant — terminal, never retried.
   */
  ensureFreshToken(force = false): Promise<string> {
    return this.runner.ensureFreshToken(force);
  }

  async getProfile(): Promise<GmailProfile> {
    const parsed = await this.apiCall('users.getProfile', { userId: 'me' }, 'getProfile');
    const rec = unwrap(parsed, 'emailAddress');
    if (!rec || typeof rec.emailAddress !== 'string' || typeof rec.historyId !== 'string') {
      throw new GmailApiError(200, parsed, 'getProfile (unexpected shape)');
    }
    return {
      emailAddress: rec.emailAddress,
      historyId: rec.historyId,
      ...(typeof rec.messagesTotal === 'number' ? { messagesTotal: rec.messagesTotal } : {}),
      ...(typeof rec.threadsTotal === 'number' ? { threadsTotal: rec.threadsTotal } : {}),
    };
  }

  /**
   * One page of full messages — the batch primitive. ONE gog process returns
   * up to `max` complete messages (headers + decoded body), which is what
   * replaced the old list-ids-then-multipart-batch-get pair. 100k messages is
   * ~200 processes, not 100k.
   */
  async searchMessages(params: { q: string; cursor?: string; max?: number }): Promise<GmailSearchPage> {
    const args = [
      'gmail',
      'messages',
      'search',
      params.q,
      '--full',
      '--body-format',
      'html',
      '--max',
      String(params.max ?? GOG_SEARCH_PAGE_SIZE),
      ...(params.cursor ? ['--page', params.cursor] : []),
    ];
    const parsed = await this.run(args, `messages.search`);
    return extractSearchPage(parsed);
  }

  /**
   * history.list since `startHistoryId`, following pagination.
   * 404 → GmailHistoryExpiredError (connector.ts branches on it).
   */
  async listHistory(startHistoryId: string): Promise<GmailHistoryResult> {
    const history: GmailHistoryRecord[] = [];
    let historyId = startHistoryId;
    let pageToken: string | undefined;
    do {
      let parsed: unknown;
      try {
        parsed = await this.apiCall(
          'users.history.list',
          {
            userId: 'me',
            startHistoryId,
            historyTypes: 'messageAdded',
            ...(pageToken ? { pageToken } : {}),
          },
          'history.list',
        );
      } catch (err) {
        if (err instanceof GmailNotFoundError) throw new GmailHistoryExpiredError();
        throw err;
      }
      const rec = unwrap(parsed, 'historyId') ?? {};
      const page = Array.isArray(rec.history) ? rec.history : [];
      for (const h of page) {
        if (isRecord(h) && typeof h.id === 'string') {
          history.push(h as unknown as GmailHistoryRecord);
        }
      }
      if (typeof rec.historyId === 'string') historyId = rec.historyId;
      pageToken = typeof rec.nextPageToken === 'string' ? rec.nextPageToken : undefined;
    } while (pageToken);
    return { history, historyId };
  }

  /**
   * Fetch specific ids. Used by the watch/history delta path, where the id
   * set comes from history.list and Gmail search cannot address it.
   *
   * gogcli exposes no read-batch (`gog gmail batch` is delete/modify), so the
   * fan-out is bounded at `concurrency` processes and rate-limited ids are
   * re-batched after a backoff — the same shape the multipart client used for
   * per-part 429s, with the same conservative width.
   */
  async batchGetMessages(ids: readonly string[]): Promise<Map<string, GmailMessage | 'not-found'>> {
    const out = new Map<string, GmailMessage | 'not-found'>();
    const bad = ids.find((id) => !GMAIL_ID_RE.test(id));
    if (bad !== undefined) {
      // Ids become argv. Refuse anything that isn't Google's own alphabet.
      throw new GmailApiError(400, { id: bad }, 'messages.get (invalid message id)');
    }
    let pending = [...new Set(ids)];
    let attempt = 0;
    /** gog's last words on a retryable failure, for the give-up message. */
    let lastFailureDetail: string | undefined;
    while (pending.length > 0) {
      const retryIds: string[] = [];
      let retryAfterMs = 0;
      for (let i = 0; i < pending.length; i += this.concurrency) {
        if (this.signal?.aborted) return out;
        const chunk = pending.slice(i, i + this.concurrency);
        const settled = await Promise.all(
          chunk.map(
            async (id): Promise<{ id: string; value: GmailMessage | 'not-found' | 'retry'; retryAfterMs: number }> => {
              try {
                const parsed = await this.run(['gmail', 'raw', id, '--format', 'full'], `messages.get ${id}`, {
                  // Rate-limit retries are coordinated across the whole chunk,
                  // not per-process: N processes each sleeping independently
                  // would re-trip the same concurrency cap on wake.
                  noRetry: true,
                });
                const msg = normalizeGogMessage(parsed);
                if (!msg) throw new GmailApiError(200, parsed, `messages.get ${id} (unexpected shape)`);
                // Identity comes from the request, not the response body.
                return { id, value: msg.id === id ? msg : { ...msg, id }, retryAfterMs: 0 };
              } catch (err) {
                if (err instanceof GmailNotFoundError) return { id, value: 'not-found', retryAfterMs: 0 };
                if (err instanceof GmailApiError && isRateLimited(err.status, err.body)) {
                  // Keep the last one so a give-up can say what actually
                  // happened instead of just "rate limit".
                  lastFailureDetail = describeFailure({ status: err.status, body: err.body });
                  return { id, value: 'retry', retryAfterMs: retryAfterOf(err) };
                }
                throw err;
              }
            },
          ),
        );
        for (const r of settled) {
          if (r.value === 'retry') {
            retryIds.push(r.id);
            if (r.retryAfterMs > retryAfterMs) retryAfterMs = r.retryAfterMs;
          } else {
            out.set(r.id, r.value);
          }
        }
      }
      if (retryIds.length === 0) break;
      if (attempt >= this.runner.maxRetries)
        throw new GmailRateLimitError(`messages.get (${retryIds.length} ids)`, lastFailureDetail);
      await this.runner.waitForRetry(retryAfterMs > 0 ? retryAfterMs : this.runner.backoff(attempt), this.signal);
      attempt += 1;
      pending = retryIds;
    }
    return out;
  }

  /** Native thread mutes are independent of Inbox labels and message flags. */
  readMutedThreadPage(after: string | null, signal?: AbortSignal): Promise<MutedThreadPage> {
    return createMutedThreadReader((params, pageSignal) =>
      this.sourceRun(
        ['api', 'call', 'gmail', 'v1', 'users.threads.list', '--params', JSON.stringify(params)],
        pageSignal,
      ),
    ).readMutedThreadPage(after, signal ?? this.signal);
  }

  /** New source path: strict resources, bounded pages, no curated-row coercion. */
  async listSourceMessages(q: string, pageToken?: string): Promise<{ ids: string[]; nextPageToken?: string }> {
    const raw = await this.sourceRun([
      'api',
      'call',
      'gmail',
      'v1',
      'users.messages.list',
      '--params',
      JSON.stringify({ userId: 'me', q, maxResults: GOG_SEARCH_PAGE_SIZE, ...(pageToken ? { pageToken } : {}) }),
    ]);
    requireSource(isRecord(raw), 'invalid-gmail-list');
    requireSource(
      raw.resultSizeEstimate === undefined ||
        (typeof raw.resultSizeEstimate === 'number' &&
          Number.isSafeInteger(raw.resultSizeEstimate) &&
          raw.resultSizeEstimate >= 0),
      'invalid-gmail-list',
    );
    requireSource(
      Array.isArray(raw.messages) || (raw.messages === undefined && raw.resultSizeEstimate === 0),
      'invalid-gmail-list',
    );
    const ids = (raw.messages ?? []).map((m: unknown) => {
      requireSource(isRecord(m) && typeof m.id === 'string' && GMAIL_ID_RE.test(m.id), 'invalid-gmail-id');
      return m.id;
    });
    requireSource(ids.length <= GOG_SEARCH_PAGE_SIZE && new Set(ids).size === ids.length, 'invalid-gmail-list');
    requireSource(
      raw.nextPageToken === undefined || (typeof raw.nextPageToken === 'string' && raw.nextPageToken.length > 0),
      'invalid-gmail-page',
    );
    return { ids, ...(raw.nextPageToken ? { nextPageToken: raw.nextPageToken as string } : {}) };
  }
  async getSourceMessage(id: string): Promise<GmailSourceMessage> {
    requireSource(GMAIL_ID_RE.test(id), 'invalid-gmail-id');
    return validateGmailResource(await this.sourceRun(['gmail', 'raw', id, '--format', 'full']), id);
  }
  async sourceHistory(
    startHistoryId: string,
    pageToken?: string,
  ): Promise<{ ids: string[]; historyId: string; nextPageToken?: string }> {
    let raw: unknown;
    try {
      raw = await this.sourceRun([
        'api',
        'call',
        'gmail',
        'v1',
        'users.history.list',
        '--params',
        JSON.stringify({ userId: 'me', startHistoryId, maxResults: 25, ...(pageToken ? { pageToken } : {}) }),
      ]);
    } catch (error) {
      if (error instanceof GmailNotFoundError) throw new GmailHistoryExpiredError();
      throw error;
    }
    requireSource(
      isRecord(raw) && typeof raw.historyId === 'string' && /^\d+$/.test(raw.historyId),
      'invalid-gmail-history',
    );
    requireSource(
      raw.history === undefined || (Array.isArray(raw.history) && raw.history.length <= 25),
      'invalid-gmail-history',
    );
    const ids = new Set<string>();
    for (const h of raw.history ?? []) {
      requireSource(isRecord(h) && typeof h.id === 'string' && /^\d+$/.test(h.id), 'invalid-gmail-history');
      for (const key of ['messages', 'messagesAdded', 'messagesDeleted', 'labelsAdded', 'labelsRemoved']) {
        const entries = h[key];
        requireSource(entries === undefined || Array.isArray(entries), 'invalid-gmail-history');
        for (const e of entries ?? []) {
          requireSource(isRecord(e), 'invalid-gmail-history');
          const m = key === 'messages' ? e : e.message;
          requireSource(isRecord(m) && typeof m.id === 'string' && GMAIL_ID_RE.test(m.id), 'invalid-gmail-history');
          ids.add(m.id);
        }
      }
    }
    requireSource(
      raw.nextPageToken === undefined || (typeof raw.nextPageToken === 'string' && raw.nextPageToken.length > 0),
      'invalid-gmail-page',
    );
    requireSource(ids.size <= 2000, 'gmail-history-page-limit');
    return {
      ids: [...ids],
      historyId: raw.historyId,
      ...(raw.nextPageToken ? { nextPageToken: raw.nextPageToken as string } : {}),
    };
  }
  async downloadSourceAttachment(
    messageId: string,
    attachmentId: string,
    path: string,
    signal?: AbortSignal,
  ): Promise<void> {
    requireSource(
      GMAIL_ID_RE.test(messageId) && GMAIL_ID_RE.test(attachmentId) && isAbsolute(path),
      'invalid-gmail-attachment',
    );
    await this.sourceRun(['gmail', 'attachment', messageId, attachmentId, '--out', path], signal);
  }
  private async sourceRun(args: string[], signal?: AbortSignal): Promise<unknown> {
    try {
      return await this.run(args, 'source-read', { strict: true, ...(signal ? { signal } : {}) });
    } catch (error) {
      // Preserve machine-readable status without putting provider content into messages/logs.
      if (error instanceof GmailNotFoundError) throw new GmailNotFoundError('source-read', null, error.gmailDiagnostic);
      if (error instanceof GmailApiError)
        throw new GmailApiError(
          error.status,
          null,
          `source-read (${sourceFailureReason(error.body)})`,
          error.gmailDiagnostic,
        );
      if (error instanceof GogProcessError)
        throw new GogProcessError('source-read', error.exitCode, 'helper failed', error.gmailDiagnostic);
      if (error instanceof GmailRateLimitError)
        throw new GmailRateLimitError('source-read', undefined, error.gmailDiagnostic);
      throw error;
    }
  }

  // ─── internals ───────────────────────────────────────────────────────────

  private apiCall(method: string, params: Record<string, unknown>, what: string): Promise<unknown> {
    return this.run(['api', 'call', 'gmail', 'v1', method, '--params', JSON.stringify(params)], what);
  }

  /** One gog invocation under the read flags (`GLOBAL_FLAGS`); see GogRunner.run. */
  private run(
    commandArgs: readonly string[],
    what: string,
    opts: { noRetry?: boolean; strict?: boolean; signal?: AbortSignal } = {},
  ): Promise<unknown> {
    return this.runner.run(commandArgs, what, opts);
  }
}

/**
 * Flags appended to every invocation. `--json` puts a stable document on
 * stdout (human output goes to stderr). The rest confine the helper: no
 * mutations, no sends, no prompts, and only the exact commands we use.
 *
 * `--wrap-untrusted` is intentionally absent — see the module header.
 */
const GLOBAL_FLAGS: readonly string[] = [
  '--json',
  '--no-input',
  '--readonly',
  '--gmail-no-send',
  `--enable-commands-exact=${GOG_ENABLED_COMMANDS.join(',')}`,
];

function retryAfterOf(err: GmailApiError): number {
  const v = (err as GmailApiError & { retryAfterMs?: number }).retryAfterMs;
  return typeof v === 'number' ? v : 0;
}
