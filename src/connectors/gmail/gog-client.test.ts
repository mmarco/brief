/**
 * GogGmailClient — the fetch layer that replaced the hand-rolled REST +
 * multipart client.
 *
 * The three behaviors this file exists to pin down are the ones that used to
 * live in client.ts and would otherwise have died with it:
 *   1. 401 → refresh once via auth.ts → re-invoke (gog holds a static token)
 *   2. 429 / Retry-After backoff, with a conservative fan-out
 *   3. GmailHistoryExpiredError on a stale startHistoryId
 *
 * Plus the security invariant the whole design turns on: the access token
 * reaches gog through the child's ENVIRONMENT, never through argv.
 */

import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GmailApiError,
  GmailHistoryExpiredError,
  GmailNotFoundError,
  GmailRateLimitError,
  GogBinaryMissingError,
  GogProcessError,
  GogGmailClient,
  GOG_ENABLED_COMMANDS,
  GOG_SEARCH_PAGE_SIZE,
  classifyGogFailure,
  isPerMinuteQuotaError,
  QUOTA_WINDOW_MS,
  type GogRunResult,
  extractSearchPage,
  gogArgsNeverCarryToken,
  isRateLimited,
  normalizeGogMessage,
  parseRetryAfter,
  MAX_RETRY_AFTER_MS,
} from './gog-client.js';
import { createGmailFixture, fixtureTokens, type GmailFixture, type GmailFixtureOptions } from './test-fixtures.js';

const NOW = Date.parse('2026-09-10T12:00:00Z');
const CREDS = { clientId: 'c', clientSecret: 's' };

function mk(
  fx: GmailFixture,
  over: Partial<ConstructorParameters<typeof GogGmailClient>[0]> = {},
): { client: GogGmailClient; slept: number[] } {
  const slept: number[] = [];
  const client = new GogGmailClient({
    credentials: CREDS,
    tokens: fixtureTokens(NOW),
    binaryPath: '/nonexistent/gog',
    gogHome: '/tmp/brief-gog-home-test',
    fetchImpl: fx.fetchImpl,
    spawnFn: fx.spawnFn,
    nowMs: () => NOW,
    sleep: async (ms) => {
      slept.push(ms);
    },
    ...over,
  });
  return { client, slept };
}

function fixture(opts: GmailFixtureOptions = {}): GmailFixture {
  return createGmailFixture({ nowMs: () => NOW, ...opts });
}

// ─── the token never touches argv ──────────────────────────────────────────

describe('access token handling', () => {
  it('passes the token in GOG_ACCESS_TOKEN and never in argv', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    await client.getProfile();
    await client.searchMessages({ q: 'after:2026/1/1' });
    await client.batchGetMessages(['fx000001']);

    expect(fx.invocations.length).toBeGreaterThanOrEqual(3);
    const token = fixtureTokens(NOW).accessToken;
    for (const inv of fx.invocations) {
      expect(inv.env.GOG_ACCESS_TOKEN).toBe(token);
      expect(gogArgsNeverCarryToken(inv.args, token)).toBe(true);
      // Belt and braces: the raw argv string must not contain it either.
      expect(inv.args.join(' ')).not.toContain(token);
    }
  });

  it('hands gog a minimal env: no Brief secrets, GOG_HOME forced to our own dir', async () => {
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    const prevSecret = process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET;
    process.env.ANTHROPIC_API_KEY = 'sk-ant-should-not-leak';
    process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET = 'google-secret-should-not-leak';
    try {
      const fx = fixture();
      const { client } = mk(fx, { gogHome: '/tmp/brief-owned-gog-home' });
      await client.getProfile();
      const env = fx.invocations[0]!.env;
      expect(env.ANTHROPIC_API_KEY).toBeUndefined();
      expect(env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET).toBeUndefined();
      expect(env.GOG_HOME).toBe('/tmp/brief-owned-gog-home');
    } finally {
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
      if (prevSecret === undefined) delete process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET;
      else process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET = prevSecret;
    }
  });

  it('every invocation carries the hardening flags and the exact-command allowlist', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    await client.getProfile();
    const args = fx.invocations[0]!.args;
    expect(args).toContain('--json');
    expect(args).toContain('--readonly');
    expect(args).toContain('--gmail-no-send');
    expect(args).toContain('--no-input');
    expect(args).toContain(`--enable-commands-exact=${GOG_ENABLED_COMMANDS.join(',')}`);
    // --wrap-untrusted would corrupt the raw body we persist; wrapping
    // belongs at prompt-construction time, not at ingest.
    expect(args.join(' ')).not.toContain('--wrap-untrusted');
  });
});

// ─── batched fetch with real bodies ────────────────────────────────────────

describe('searchMessages (the batch primitive)', () => {
  it('returns FULL messages — real MIME bodies, not the snippet — in ONE process', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    const page = await client.searchMessages({ q: 'after:2026/1/1 -in:spam -in:trash', max: 500 });

    expect(page.messages).toHaveLength(6);
    expect(fx.invocations).toHaveLength(1); // one process for the whole page

    const anna = page.messages.find((m) => m.id === 'fx000001')!;
    const html = anna.payload?.parts?.find((p) => p.mimeType === 'text/html');
    expect(html?.body?.data).toBeTruthy();
    expect(Buffer.from(html!.body!.data!, 'base64url').toString('utf8')).toContain('Design review runs long');
    // The snippet is still there, but it is not the body.
    expect(anna.snippet).toBe('Can we move the Q3 launch sync to Thursday?');
  });

  it('paginates through the cursor gog hands back', async () => {
    const fx = fixture({ pageSize: 2 });
    const { client } = mk(fx);
    const first = await client.searchMessages({ q: 'q', max: 2 });
    expect(first.messages).toHaveLength(2);
    expect(first.nextPageToken).toBe('2');
    const second = await client.searchMessages({ q: 'q', max: 2, cursor: first.nextPageToken! });
    expect(second.messages.map((m) => m.id)).not.toEqual(first.messages.map((m) => m.id));
    expect(fx.invocations[1]!.args).toContain('--page');
  });

  it("accepts gogcli's flattened row shape as well as the lossless API resource", async () => {
    const fx = fixture({ searchShape: 'flat' });
    const { client } = mk(fx);
    const page = await client.searchMessages({ q: 'q' });
    const anna = page.messages.find((m) => m.id === 'fx000001')!;
    // Synthesized into a payload so message-mapper + mime have one code path.
    expect(anna.payload?.headers?.find((h) => h.name === 'From')?.value).toContain('anna@example.com');
    const part = anna.payload?.parts?.[0];
    expect(part?.mimeType).toBe('text/html');
    expect(Buffer.from(part!.body!.data!, 'base64url').toString('utf8')).toContain('Design review runs long');
  });
});

describe('batchGetMessages (the history-delta path)', () => {
  it('fetches many ids with a bounded fan-out and maps 404s to not-found', async () => {
    const fx = fixture({ missingOnGet: ['fx000003'] });
    const { client } = mk(fx, { concurrency: 2 });
    const got = await client.batchGetMessages(['fx000001', 'fx000002', 'fx000003']);
    expect(got.get('fx000001')).toMatchObject({ id: 'fx000001' });
    expect(got.get('fx000003')).toBe('not-found');
    expect(client.concurrency).toBe(2);
  });

  it("refuses an id that is not Gmail's own alphabet (it becomes argv)", async () => {
    const fx = fixture();
    const { client } = mk(fx);
    await expect(client.batchGetMessages(['ok1', '--access-token=leak'])).rejects.toBeInstanceOf(GmailApiError);
    expect(fx.invocations).toHaveLength(0);
  });
});

// ─── behavior 1: 401 → refresh once → retry ────────────────────────────────

describe('401 handling', () => {
  it('401 → refresh once → re-invoke succeeds', async () => {
    const fx = fixture({ unauthorizedUntilRefresh: true });
    const { client } = mk(fx);
    const profile = await client.getProfile();
    expect(profile.emailAddress).toBe('fixture-user@gmail.com');
    expect(fx.refreshCount()).toBe(1);
    // Two spawns: the 401 and the retry. The second carries the NEW token.
    expect(fx.invocations).toHaveLength(2);
    expect(fx.invocations[0]!.env.GOG_ACCESS_TOKEN).toBe('fixture-access-token');
    expect(fx.invocations[1]!.env.GOG_ACCESS_TOKEN).toBe('fixture-access-token-1');
  });

  it('401 → refresh fails with invalid_grant → terminal "Reconnect", NO retry loop', async () => {
    const fx = fixture({ unauthorizedUntilRefresh: true, refreshStatus: 400 });
    const { client } = mk(fx);
    const err = await client.getProfile().catch((e: unknown) => e);
    expect((err as Error).name).toBe('GmailAuthRevokedError');
    expect((err as Error).message).toContain('Reconnect');
    // CLAUDE.md carry-over: the token endpoint is hit exactly once. A retry
    // loop around it is what got us rate-limited by Google before.
    expect(fx.refreshCount()).toBe(1);
  });

  it('a second 401 after the refresh is NOT refreshed again — it surfaces', async () => {
    // The fixture keeps 401ing because the refreshed token is still rejected.
    const fx = fixture();
    const always401 = (async () => ({
      stdout: JSON.stringify({ error: { code: 401, status: 'UNAUTHENTICATED', message: 'bad creds' } }),
      stderr: '',
      code: 1,
    })) as GmailFixture['spawnFn'];
    const { client } = mk(fx, { spawnFn: always401 });
    const err = await client.getProfile().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as GmailApiError).status).toBe(401);
    expect(fx.refreshCount()).toBe(1);
  });
});

// ─── behavior 2: 429 / Retry-After ─────────────────────────────────────────

describe('429 / Retry-After', () => {
  it('honors the Retry-After gog reports, then retries and succeeds', async () => {
    const fx = fixture({ rateLimitOnce: ['search'], retryAfterSeconds: 7 });
    const { client, slept } = mk(fx);
    const page = await client.searchMessages({ q: 'q' });
    expect(page.messages).toHaveLength(6);
    expect(slept).toEqual([7000]);
  });

  it('falls back to exponential backoff when no Retry-After is present', async () => {
    const fx = fixture({ rateLimitOnce: ['search'] });
    const { client, slept } = mk(fx, { baseBackoffMs: 250 });
    await client.searchMessages({ q: 'q' });
    expect(slept).toEqual([250]);
  });

  it('gives up with GmailRateLimitError after maxRetries', async () => {
    const always429 = (async () => ({
      stdout: JSON.stringify({
        error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Too many concurrent requests for user.' },
      }),
      stderr: '',
      code: 1,
    })) as GmailFixture['spawnFn'];
    const fx = fixture();
    const { client, slept } = mk(fx, { spawnFn: always429, maxRetries: 2, baseBackoffMs: 10 });
    await expect(client.searchMessages({ q: 'q' })).rejects.toBeInstanceOf(GmailRateLimitError);
    expect(slept).toHaveLength(2);
  });

  it('re-batches only the rate-limited ids in batchGetMessages', async () => {
    const fx = fixture({ rateLimitOnce: ['fx000002'] });
    const { client, slept } = mk(fx, { concurrency: 10, baseBackoffMs: 5 });
    const got = await client.batchGetMessages(['fx000001', 'fx000002', 'fx000003']);
    expect(got.size).toBe(3);
    expect(got.get('fx000002')).toMatchObject({ id: 'fx000002' });
    expect(slept).toHaveLength(1);
    // 3 first-pass + 1 re-batched = 4 processes, not 6.
    expect(fx.invocations.filter((i) => i.args[1] === 'raw')).toHaveLength(4);
  });

  it('parseRetryAfter: seconds, HTTP-date, garbage, and the clamp', () => {
    expect(parseRetryAfter('12', NOW)).toBe(12_000);
    expect(parseRetryAfter(30, NOW)).toBe(30_000);
    expect(parseRetryAfter(new Date(NOW + 5000).toUTCString(), NOW)).toBe(5000);
    expect(parseRetryAfter('not-a-thing', NOW)).toBe(0);
    expect(parseRetryAfter(null, NOW)).toBe(0);
    // A hostile or clock-skewed value must not park a backfill for hours.
    expect(parseRetryAfter('99999', NOW)).toBe(MAX_RETRY_AFTER_MS);
  });

  it('isRateLimited: 429/5xx yes, 403+rateLimitExceeded yes, 403+dailyLimitExceeded no', () => {
    expect(isRateLimited(429, null)).toBe(true);
    expect(isRateLimited(503, null)).toBe(true);
    expect(isRateLimited(403, { error: { errors: [{ reason: 'userRateLimitExceeded' }] } })).toBe(true);
    expect(isRateLimited(403, { error: { errors: [{ reason: 'dailyLimitExceeded' }] } })).toBe(false);
    expect(isRateLimited(404, null)).toBe(false);
  });
});

// ─── behavior 3: history expiry ────────────────────────────────────────────

describe('listHistory', () => {
  it('returns messagesAdded since the given historyId', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    const res = await client.listHistory(String(7_442_000 + 30));
    const ids = res.history.flatMap((h) => (h.messagesAdded ?? []).map((a) => a.message.id));
    expect(ids).toEqual(['fx000004', 'fx000005', 'fx000006']);
    expect(res.historyId).toBe(fx.currentHistoryId());
  });

  it('a startHistoryId Google no longer has → GmailHistoryExpiredError', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    await expect(client.listHistory('1')).rejects.toBeInstanceOf(GmailHistoryExpiredError);
  });
});

// ─── failure surfaces ──────────────────────────────────────────────────────

describe('helper failures', () => {
  it('a missing gog binary is a typed GogBinaryMissingError, not a bare ENOENT', async () => {
    const fx = fixture();
    // No spawnFn → the REAL spawn runs against a path that does not exist.
    const client = new GogGmailClient({
      credentials: CREDS,
      tokens: fixtureTokens(NOW),
      binaryPath: '/definitely/not/here/gog',
      gogHome: '/tmp/brief-gog-home-test',
      fetchImpl: fx.fetchImpl,
      nowMs: () => NOW,
    });
    const err = await client.getProfile().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GogBinaryMissingError);
    expect((err as Error).message).toContain('npm run install:gog');
  });

  it('gog exiting non-zero with only stderr becomes GogProcessError carrying that stderr', async () => {
    const fx = fixture({ failure: { code: 2, stderr: 'gog: fatal: config is corrupt\n' } });
    const { client } = mk(fx);
    const err = await client.getProfile().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GogProcessError);
    expect((err as GogProcessError).exitCode).toBe(2);
    expect((err as GogProcessError).stderr).toContain('config is corrupt');
  });

  it('malformed JSON on stdout is a typed error, not a crash', async () => {
    const fx = fixture({ stdoutOverride: 'Welcome to gog!\nnot json at all' });
    const { client } = mk(fx);
    const err = await client.getProfile().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as Error).message).toContain('unparseable JSON');
  });

  it('a JSON document preceded by a banner line on stdout still parses', async () => {
    const fx = fixture();
    const banner: GmailFixture['spawnFn'] = async (args, env, signal) => {
      const res = await fx.spawnFn(args, env, signal);
      return { ...res, stdout: `gog v0.40.0\n${res.stdout}` };
    };
    const { client } = mk(fx, { spawnFn: banner });
    await expect(client.getProfile()).resolves.toMatchObject({ emailAddress: 'fixture-user@gmail.com' });
  });

  it('a 404 is GmailNotFoundError everywhere except history (where it means expiry)', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    // On a specific message, 404 is data: the message is gone.
    await expect(client.batchGetMessages(['nosuchid'])).resolves.toEqual(new Map([['nosuchid', 'not-found']]));
    // Anywhere else it is an error the caller has to see.
    const notFound = (async () => ({
      stdout: JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'gone' } }),
      stderr: '',
      code: 1,
    })) as GmailFixture['spawnFn'];
    await expect(mk(fx, { spawnFn: notFound }).client.searchMessages({ q: 'q' })).rejects.toBeInstanceOf(
      GmailNotFoundError,
    );
    // …and the raw classifier agrees.
    expect(
      classifyGogFailure({
        stdout: JSON.stringify({ error: { code: 404, status: 'NOT_FOUND', message: 'gone' } }),
        stderr: '',
        code: 1,
      }).status,
    ).toBe(404);
  });

  it('getProfile with an unexpected shape is a typed error, not a null dereference', async () => {
    const fx = fixture({ stdoutOverride: '{"nothing":"useful"}' });
    const { client } = mk(fx);
    const err = await client.getProfile().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as Error).message).toContain('unexpected shape');
  });
});

// ─── pure helpers ──────────────────────────────────────────────────────────

describe('classifyGogFailure', () => {
  it('reads a JSON error envelope on stdout', () => {
    const f = classifyGogFailure(
      {
        stdout: JSON.stringify({
          error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'slow down', retryAfter: '3' },
        }),
        stderr: '',
        code: 1,
      },
      NOW,
    );
    expect(f.status).toBe(429);
    expect(f.retryAfterMs).toBe(3000);
  });

  it('falls back to the canonical status name, then to a regex over the text', () => {
    expect(classifyGogFailure({ stdout: '{"status":"NOT_FOUND"}', stderr: '', code: 1 }, NOW).status).toBe(404);
    expect(
      classifyGogFailure({ stdout: '', stderr: 'googleapi: Error 403: Rate Limit Exceeded', code: 1 }, NOW).status,
    ).toBe(403);
    expect(classifyGogFailure({ stdout: '', stderr: 'request failed: HTTP 503', code: 1 }, NOW).status).toBe(503);
    expect(classifyGogFailure({ stdout: '', stderr: 'RESOURCE_EXHAUSTED', code: 1 }, NOW).status).toBe(429);
  });

  it('refuses to invent a status it cannot find', () => {
    const f = classifyGogFailure({ stdout: '', stderr: 'dyld: library not loaded', code: 133 }, NOW);
    expect(f.status).toBe(0);
  });
});

describe('normalizeGogMessage / extractSearchPage', () => {
  it('drops a row with no id rather than indexing gmail:undefined', () => {
    expect(normalizeGogMessage({ threadId: 't', subject: 's' })).toBeNull();
    expect(normalizeGogMessage('nope')).toBeNull();
  });

  it('derives internalDate from an ISO date when gog does not send the epoch form', () => {
    const m = normalizeGogMessage({ id: 'a', date: '2026-09-10T12:00:00Z', subject: 's', from: 'x@y.com' })!;
    expect(m.internalDate).toBe(String(NOW));
  });

  it('folds array-shaped recipients into an RFC 5322 header value', () => {
    const m = normalizeGogMessage({
      id: 'a',
      from: { name: 'Anna Lopez', email: 'anna@example.com' },
      to: ['x@y.com', { name: 'Bob', email: 'bob@z.io' }],
      subject: 's',
    })!;
    expect(m.payload?.headers?.find((h) => h.name === 'From')?.value).toBe('"Anna Lopez" <anna@example.com>');
    expect(m.payload?.headers?.find((h) => h.name === 'To')?.value).toBe('x@y.com, "Bob" <bob@z.io>');
  });

  it("finds the message array under any of gog's plausible envelope keys", () => {
    const one = { id: 'a', subject: 's', from: 'x@y.com' };
    expect(extractSearchPage({ messages: [one], nextPageToken: 'n' })).toMatchObject({ nextPageToken: 'n' });
    expect(extractSearchPage({ results: [one] }).messages).toHaveLength(1);
    expect(extractSearchPage({ result: { messages: [one] } }).messages).toHaveLength(1);
    expect(extractSearchPage([one]).messages).toHaveLength(1);
    expect(extractSearchPage({ nothing: true }).messages).toHaveLength(0);
  });
});

describe('gogHome isolation', () => {
  it("never points gog at the user's own gogcli config", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-gog-home-'));
    try {
      const fx = fixture();
      const { client } = mk(fx, { gogHome: dir });
      await client.getProfile();
      expect(fx.invocations[0]!.env.GOG_HOME).toBe(dir);
      expect(fx.invocations[0]!.env.GOG_HOME).not.toContain('.config/gogcli');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * Exit-code classification.
 *
 * gog documents its exit codes in `gog schema --json`
 * (`automation.exit_codes`). That is a machine-readable part of the CLI
 * contract, so it is a stronger signal than regexing the human-facing error
 * prose — which is free to change wording in any release. These lock in the
 * mapping verified against v0.40.0.
 */
describe('classifyGogFailure — documented exit codes', () => {
  const bare = (code: number): GogRunResult => ({
    stdout: '',
    // Deliberately unparseable prose: the exit code alone must carry it.
    stderr: 'something went wrong',
    code,
  });

  it.each([
    [4, 401, 'auth_required'],
    [5, 404, 'not_found'],
    [6, 403, 'permission_denied'],
    [7, 429, 'rate_limited'],
    [8, 503, 'retryable'],
  ])('exit %i (%s) maps to HTTP %i', (exit, http) => {
    expect(classifyGogFailure(bare(exit)).status).toBe(http);
  });

  it.each([2, 10, 11, 130])('exit %i is not an API error and stays status 0', (exit) => {
    expect(classifyGogFailure(bare(exit)).status).toBe(0);
  });

  it('a JSON envelope still wins over the exit code', () => {
    // The envelope distinguishes 500 from 503; exit 8 cannot. When gog gives
    // us both, the more specific one must survive.
    const res: GogRunResult = {
      stdout: JSON.stringify({ error: { code: 500, message: 'backend error' } }),
      stderr: '',
      code: 8,
    };
    expect(classifyGogFailure(res).status).toBe(500);
  });

  it('falls back to the text regex when the exit code says nothing', () => {
    const res: GogRunResult = {
      stdout: '',
      stderr: 'googleapi: Error 403: insufficient permissions',
      code: 1, // generic 'error'
    };
    expect(classifyGogFailure(res).status).toBe(403);
  });

  it('a null exit code (killed by signal) does not throw', () => {
    const res: GogRunResult = { stdout: '', stderr: 'killed', code: null };
    expect(() => classifyGogFailure(res)).not.toThrow();
    expect(classifyGogFailure(res).status).toBe(0);
  });
});

/**
 * Command-policy coverage.
 *
 * The first real-account backfill (2026-09-11) died with:
 *
 *   Discovery method "gmail.users.getProfile" requires explicit
 *   command-policy permission; add "api.gmail.users.getprofile"
 *   to --enable-commands
 *
 * `api.call` alone does not authorize the methods reached through it. The
 * pre-existing assertion compared the flag against GOG_ENABLED_COMMANDS
 * itself, so it was tautological and passed while the list was incomplete.
 * These assert the literal strings instead, and are the only thing standing
 * between a missing entry and a backfill that fails on every single run.
 *
 * Every spelling here was verified against the v0.40.0 binary.
 */
describe('GOG_ENABLED_COMMANDS — policy coverage', () => {
  const list: readonly string[] = GOG_ENABLED_COMMANDS;

  it.each([
    ['gmail.messages.search', 'backfill page fetch'],
    ['gmail.raw', 'history-delta message fetch'],
    ['api.call', 'the Discovery bridge itself'],
    ['api.gmail.users.getprofile', 'getProfile — learns the account address'],
    ['api.gmail.users.history.list', 'listHistory — incremental sync'],
  ])('authorizes %s (%s)', (cmd) => {
    expect(list).toContain(cmd);
  });

  it('authorizes a policy for every api.call method the client uses', () => {
    // Mirrors the apiCall() call sites. Adding a new one without its policy
    // entry is the exact bug this catches.
    const methodsUsed = ['users.getProfile', 'users.history.list', 'users.threads.list'];
    for (const method of methodsUsed) {
      const policy = `api.gmail.${method.toLowerCase()}`;
      expect(list).toContain(policy);
    }
  });

  it('grants nothing that can mutate a mailbox', () => {
    // Read-only posture: --readonly and --gmail-no-send are belt and braces,
    // but the command list itself must not name a write.
    for (const cmd of list) {
      expect(cmd).not.toMatch(/send|modify|trash|delete|archive|import|trim/i);
    }
  });
});

/**
 * Per-minute quota backoff.
 *
 * The first real-account backfill died on:
 *
 *   Google API error (403 rateLimitExceeded): Quota exceeded for quota metric
 *   'Total Query Cost' and limit 'Units per minute per user'
 *
 * That was classified correctly as retryable, but the generic exponential
 * curve (1+2+4+8+16 = 31s, capped at 30s) gave up INSIDE the 60s window it
 * was waiting on, while every retry spent more of the quota. These lock in
 * that a per-minute quota error waits out the whole window.
 */
describe('per-minute quota backoff', () => {
  it.each([
    "Google API error (403 rateLimitExceeded): Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'",
    'Quota exceeded ... limit "Units per minute per user"',
  ])('recognizes %s', (body) => {
    expect(isPerMinuteQuotaError(body)).toBe(true);
  });

  it.each([
    'Google API error (401 authError): Request had invalid authentication credentials.',
    'Note: Using direct access token (expires in ~1 hour; no auto-refresh)',
    '',
    // The load-bearing negative. Google reuses `rateLimitExceeded` for a
    // concurrency cap that clears in milliseconds; treating it as a quota
    // error would park a backfill for a full minute on a transient blip.
    'Too many concurrent requests for user.',
  ])('does not over-match %s', (body) => {
    expect(isPerMinuteQuotaError(body)).toBe(false);
  });

  it('does not match the bare reason code, which is shared by both caps', () => {
    expect(isPerMinuteQuotaError({ error: { errors: [{ reason: 'rateLimitExceeded' }] } })).toBe(false);
  });

  it('matches a structured body carrying the quota message', () => {
    expect(
      isPerMinuteQuotaError({
        error: { message: "Quota exceeded for quota metric 'Total Query Cost'" },
      }),
    ).toBe(true);
  });

  it('waits at least a full minute, longer than the exponential cap', () => {
    // The generic curve tops out at 30s. Anything less than the window means
    // giving up before the quota can refill.
    expect(QUOTA_WINDOW_MS).toBeGreaterThanOrEqual(60_000);
    expect(QUOTA_WINDOW_MS).toBeGreaterThan(30_000);
  });
});

// ─── the search page size is a quota constraint, not a tuning knob ────────

/**
 * `--max` was 500 (Gmail's list cap) on the first real-account backfill and
 * failed on every run with gog exit 7 and no API error text to explain it:
 * `--full` makes each result cost a `messages.get` at 5 quota units, and
 * Google budgets ~250 units/sec/user, so one page of 500 is a ~2500-unit
 * burst. Nothing pinned the value afterwards, so the fix was one careless
 * edit away from coming back — as an opaque rate-limit, not a test failure.
 */
describe('GOG_SEARCH_PAGE_SIZE', () => {
  it('stays inside the per-second quota budget', () => {
    // 5 quota units per --full result against ~250 units/sec/user.
    expect(GOG_SEARCH_PAGE_SIZE * 5).toBeLessThanOrEqual(250);
  });

  it('is what searchMessages puts on the command line by default', async () => {
    const fx = fixture();
    const { client } = mk(fx);
    await client.searchMessages({ q: 'after:2026/1/1' });
    const args = fx.invocations[0]!.args;
    const max = args[args.indexOf('--max') + 1];
    expect(max).toBe(String(GOG_SEARCH_PAGE_SIZE));
    // --full is what makes the page expensive; it is also what makes the
    // bodies real, so it must stay and the page size must stay small.
    expect(args).toContain('--full');
  });

  it('is the page size the connector actually walks with', async () => {
    // PAGE_SIZE in connector.ts is this constant; a connector that paged at
    // 500 while the client defaulted to 25 would silently re-trip the quota.
    const fx = fixture();
    const { client } = mk(fx);
    await client.searchMessages({ q: 'q', max: GOG_SEARCH_PAGE_SIZE });
    const args = fx.invocations[0]!.args;
    expect(args[args.indexOf('--max') + 1]).toBe('25');
  });
});

it('the in-process fixture bounds history pages and preserves continuation', async () => {
  const { client } = mk(fixture({ pageSize: 2 }));
  const first = await client.sourceHistory('7442000');
  expect(first.ids).toEqual(['fx000001', 'fx000002']);
  expect(first.nextPageToken).toBe('2');
  const second = await client.sourceHistory('7442000', first.nextPageToken);
  expect(second.ids).toEqual(['fx000003', 'fx000004']);
  expect(second.nextPageToken).toBe('4');
  const last = await client.sourceHistory('7442000', second.nextPageToken);
  expect(last.ids).toEqual(['fx000005', 'fx000006']);
  expect(last.nextPageToken).toBeUndefined();
  expect(last.historyId).toBe(first.historyId);
});

describe('source quota failures rendered by gog', () => {
  it.each([
    {
      stdout: '',
      stderr:
        "googleapi: Error 403: Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user', rateLimitExceeded",
      code: 6,
    },
    {
      stdout: JSON.stringify({
        error: { code: 403, message: 'User-rate limit exceeded.', status: 'PERMISSION_DENIED' },
      }),
      stderr: '',
      code: 6,
    },
  ])('retries a quota response with no structured error.errors and preserves the source request', async (failure) => {
    const fx = fixture();
    let calls = 0;
    const { client, slept } = mk(fx, {
      spawnFn: async () => {
        calls++;
        return calls === 1
          ? failure
          : { code: 0, stderr: '', stdout: JSON.stringify({ messages: [], resultSizeEstimate: 0 }) };
      },
    });
    await expect(client.listSourceMessages('after:1')).resolves.toEqual({ ids: [] });
    expect(calls).toBe(2);
    expect(slept).toEqual([failure.stderr.includes('Units per minute') ? QUOTA_WINDOW_MS : 1000]);
  });
  it('does not retry permanent permission or daily quota denial', async () => {
    for (const reason of ['insufficientPermissions', 'dailyLimitExceeded', 'domainPolicy']) {
      const fx = fixture();
      let calls = 0;
      const { client, slept } = mk(fx, {
        spawnFn: async () => {
          calls++;
          return { code: 6, stdout: '', stderr: `googleapi: Error 403: ${reason}` };
        },
      });
      await expect(client.listSourceMessages('after:1')).rejects.toBeInstanceOf(GmailApiError);
      expect(calls).toBe(1);
      expect(slept).toEqual([]);
    }
  });
});

describe('native muted-thread acquisition', () => {
  it('uses the read-only Discovery thread list with the pinned IDs-only request', async () => {
    const fx = fixture();
    const calls: string[][] = [];
    const { client } = mk(fx, {
      spawnFn: async (args) => {
        calls.push([...args]);
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({ threads: [{ id: 'thread-one' }], nextPageToken: 'more', resultSizeEstimate: 2 }),
        };
      },
    });
    await expect(client.readMutedThreadPage(null)).resolves.toEqual({
      threadIds: ['thread-one'],
      nextPageToken: 'more',
      complete: false,
    });
    expect(calls[0]?.slice(0, 5)).toEqual(['api', 'call', 'gmail', 'v1', 'users.threads.list']);
    expect(JSON.parse(calls[0]![calls[0]!.indexOf('--params') + 1]!)).toEqual({
      userId: 'me',
      q: 'is:muted',
      maxResults: 500,
      fields: 'threads(id),nextPageToken,resultSizeEstimate',
    });
    expect(calls[0]?.join(' ')).toContain('api.gmail.users.threads.list');
  });
});

it.each([
  [429, 7],
  [403, 6],
  [404, 5],
  [0, 2],
] as const)('source acquisition retains safe status%s exit%s across its privacy wrapper', async (status, exitCode) => {
  const { client } = mk(fixture(), {
    maxRetries: 0,
    spawnFn: async () => ({
      code: exitCode,
      stdout: status
        ? JSON.stringify({ error: { code: status, message: 'sentinel-private-body', retryAfter: 60 } })
        : '',
      stderr: status ? '' : 'sentinel-private-body',
    }),
  });
  const error = await client.listSourceMessages('sentinel-private-query').catch((e: unknown) => e);
  expect(error).toMatchObject({
    gmailDiagnostic: { status, exitCode, operation: 'searchMessages', attempts: 1, retryAfterMs: status ? 60000 : 0 },
  });
  expect(JSON.stringify(error)).not.toContain('sentinel-private');
  expect(String(error)).not.toContain('sentinel-private');
});
