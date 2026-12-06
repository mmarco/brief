import { describe, expect, it } from 'vitest';
import { defaultSpawn, GmailApiError, GogRunner, type GogRunResult, type GogSpawnFn } from './gog-process.js';
import type { GmailTokens } from './auth.js';
import { withRunActivity } from '../../shared/node/runActivity.js';

const tokens: GmailTokens = {
  accessToken: 'ya29.test-access',
  refreshToken: '1//test-refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: 'https://www.googleapis.com/auth/gmail.readonly',
};

interface SpawnCall {
  args: readonly string[];
  stdin: string | undefined;
}

function recordingRunner(flags: readonly string[]): { runner: GogRunner; calls: SpawnCall[] } {
  const calls: SpawnCall[] = [];
  const spawnFn: GogSpawnFn = (args, _env, _signal, stdin) => {
    calls.push({ args, stdin });
    return Promise.resolve<GogRunResult>({ stdout: '{"ok":true}', stderr: '', code: 0 });
  };
  const runner = new GogRunner({
    credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
    tokens,
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn,
    flags,
  });
  return { runner, calls };
}

describe('GogRunner', () => {
  it('run passes stdin to the spawn fn', async () => {
    const { runner, calls } = recordingRunner([]);
    await runner.run(['x'], 'x', { stdin: 'body' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.stdin).toBe('body');
  });

  it('flags are appended after the command', async () => {
    const { runner, calls } = recordingRunner(['--a']);
    await runner.run(['gmail', 'drafts', 'list'], 'drafts.list');
    expect(calls[0]?.args).toEqual(['gmail', 'drafts', 'list', '--a']);
    expect(calls[0]?.args.slice(-1)).toEqual(['--a']);
    expect(calls[0]?.stdin).toBeUndefined();
  });
});

describe('GogRunner 401 handling', () => {
  /** A gog that answers exit 4 (auth_required) first, then `{"ok":true}`; and a token endpoint that always refreshes. */
  function unauthorizedOnce(): { runner: GogRunner; calls: SpawnCall[]; refreshes: () => number } {
    const calls: SpawnCall[] = [];
    let refreshes = 0;
    const spawnFn: GogSpawnFn = (args, _env, _signal, stdin) => {
      calls.push({ args, stdin });
      return Promise.resolve<GogRunResult>(
        calls.length === 1
          ? { stdout: '', stderr: 'auth required', code: 4 }
          : { stdout: '{"ok":true}', stderr: '', code: 0 },
      );
    };
    const fetchImpl = (() => {
      refreshes += 1;
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'ya29.refreshed', expires_in: 3600, token_type: 'Bearer' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as typeof fetch;
    const runner = new GogRunner({
      credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
      tokens,
      binaryPath: '/nonexistent/gog',
      gogHome: '/nonexistent/gog-home',
      spawnFn,
      fetchImpl,
      flags: [],
    });
    return { runner, calls, refreshes: () => refreshes };
  }

  it('by default refreshes and re-invokes once after a 401', async () => {
    const { runner, calls, refreshes } = unauthorizedOnce();
    expect(await runner.run(['x'], 'x', { noRetry: true })).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
    expect(refreshes()).toBe(1);
  });

  it('reinvokeOnUnauthorized: false throws the 401 after one spawn', async () => {
    const { runner, calls } = unauthorizedOnce();
    const err = await runner.run(['x'], 'x', { noRetry: true, reinvokeOnUnauthorized: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailApiError);
    expect((err as GmailApiError).status).toBe(401);
    expect(calls).toHaveLength(1);
  });
});

describe('GogRunner beforeSpawn (D10)', () => {
  /**
   * A gog that answers 429 (exit 7) `limited` times, then `{"ok":true}`; a hook that records each call and throws
   * once `held()` says so; and a token endpoint whose refresh can run a step (a hold set while it ran).
   */
  function hooked(
    limited: number,
    opts: { expired?: boolean; duringRefresh?: () => void; duringBackoff?: () => void } = {},
  ) {
    let spawns = 0;
    const hooks: number[] = [];
    let held = false;
    const spawnFn: GogSpawnFn = () => {
      spawns += 1;
      return Promise.resolve<GogRunResult>(
        spawns <= limited
          ? { stdout: '', stderr: 'rate limited', code: 7 }
          : { stdout: '{"ok":true}', stderr: '', code: 0 },
      );
    };
    const fetchImpl = (() => {
      opts.duringRefresh?.();
      return Promise.resolve(
        new Response(JSON.stringify({ access_token: 'ya29.refreshed', expires_in: 3600, token_type: 'Bearer' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }) as typeof fetch;
    const runner = new GogRunner({
      credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
      tokens: opts.expired ? { ...tokens, expiresAtMs: 0 } : tokens,
      binaryPath: '/nonexistent/gog',
      gogHome: '/nonexistent/gog-home',
      spawnFn,
      fetchImpl,
      sleep: () => {
        opts.duringBackoff?.();
        return Promise.resolve();
      },
      flags: [],
      beforeSpawn: () => {
        hooks.push(spawns);
        if (held) throw new Error('held');
      },
    });
    return {
      runner,
      spawns: () => spawns,
      hooks,
      hold: () => {
        held = true;
      },
    };
  }

  it('is called right before the first spawn and before every retry spawn', async () => {
    const h = hooked(2);
    expect(await h.runner.run(['x'], 'x')).toEqual({ ok: true });
    // Called with 0, 1 and 2 spawns made: before each of the three.
    expect(h.hooks).toEqual([0, 1, 2]);
    expect(h.spawns()).toBe(3);
  });

  it('a throw ends the run with no spawn', async () => {
    const h = hooked(0);
    h.hold();
    await expect(h.runner.run(['x'], 'x')).rejects.toThrow('held');
    expect(h.spawns()).toBe(0);
  });

  it('a hold set during a 429 backoff stops the retry spawn', async () => {
    let hold = (): void => undefined;
    const h = hooked(1, { duringBackoff: () => hold() });
    hold = h.hold;
    // The first spawn answered 429; the hold lands while the runner waits to retry.
    await expect(h.runner.run(['x'], 'x')).rejects.toThrow('held');
    expect(h.spawns()).toBe(1);
  });

  it('is checked after the token refresh, so a hold set while it ran stops the spawn', async () => {
    let hold = (): void => undefined;
    const h = hooked(0, { expired: true, duringRefresh: () => hold() });
    hold = h.hold;
    await expect(h.runner.run(['x'], 'x')).rejects.toThrow('held');
    expect(h.spawns()).toBe(0);
  });

  it('without it, the runner spawns at once', async () => {
    const { runner, calls } = recordingRunner([]);
    await runner.run(['x'], 'x');
    expect(calls).toHaveLength(1);
  });
});
describe('defaultSpawn', () => {
  it('writes stdin and closes it', async () => {
    const res = await defaultSpawn(process.execPath)(
      ['-e', 'process.stdin.pipe(process.stdout)'],
      { PATH: '/usr/bin:/bin' },
      undefined,
      'héllo\n',
    );
    expect(res.spawnError).toBeUndefined();
    expect(res.code).toBe(0);
    expect(res.stdout).toBe('héllo\n');
  });
});

describe('exact private Gmail failure diagnostics', () => {
  function failedRunner(status: number, code: number) {
    let calls = 0;
    const runner = new GogRunner({
      credentials: { clientId: 'CLIENT_SECRET_SENTINEL', clientSecret: 'SECRET_SENTINEL' },
      tokens,
      flags: [],
      binaryPath: '/nonexistent/gog',
      gogHome: '/private',
      maxRetries: 1,
      sleep: async () => {},
      spawnFn: async () => {
        calls += 1;
        return {
          code,
          stdout: JSON.stringify({
            error: {
              code: status,
              message: 'PRIVATE_BODY_SENTINEL me@example.test /private/account Bearer TOKEN_SENTINEL',
            },
          }),
          stderr: '',
        };
      },
    });
    return { runner, calls: () => calls };
  }
  it('retains exact503 across retries without calling it throttling', async () => {
    const { runner, calls } = failedRunner(503, 8);
    const error = await runner.run(['gmail', '+api'], 'getProfile').catch((e: unknown) => e);
    expect(error).toMatchObject({
      name: 'GmailTransientError',
      gmailDiagnostic: { status: 503, exitCode: 8, operation: 'getProfile', reason: 'server-error', attempts: 2 },
    });
    expect(calls()).toBe(2);
  });
  it('retains exact429 facts without copying the provider body into the error message', async () => {
    const { runner } = failedRunner(429, 7);
    const error = await runner.run(['gmail', '+api'], 'getProfile').catch((e: unknown) => e);
    expect(error).toMatchObject({
      name: 'GmailRateLimitError',
      gmailDiagnostic: { status: 429, exitCode: 7, operation: 'getProfile', attempts: 2 },
    });
    expect(String(error)).not.toMatch(/PRIVATE_BODY_SENTINEL|me@example|TOKEN_SENTINEL|\/private\/account/);
  });
  it('keeps noRetry writes to one dispatch while retaining exact failure facts', async () => {
    const { runner, calls } = failedRunner(503, 8);
    const error = await runner
      .run(['gmail', 'send'], 'send', { noRetry: true, reinvokeOnUnauthorized: false })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GmailApiError);
    expect(error).toMatchObject({ status: 503, gmailDiagnostic: { status: 503, attempts: 1 } });
    expect(calls()).toBe(1);
  });
});

// Value: protects=Settings names Google's pacing when a Gmail import waits on a rate limit (show-import-progress D5); fails_when=the backoff stops noting its reason; why_new=backoffs noted nothing; seam=none (withRunActivity)
describe('GogRunner backoff and import progress', () => {
  it('notes provider pacing while it waits on a rate limit', async () => {
    let spawns = 0;
    const runner = new GogRunner({
      credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
      tokens,
      binaryPath: '/nonexistent/gog',
      gogHome: '/nonexistent/gog-home',
      spawnFn: () =>
        Promise.resolve<GogRunResult>(
          ++spawns === 1
            ? { stdout: '', stderr: 'rate limited', code: 7 }
            : { stdout: '{"ok":true}', stderr: '', code: 0 },
        ),
      sleep: () => Promise.resolve(),
      flags: [],
    });
    const notes: unknown[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => runner.run(['x'], 'x'),
    );
    expect(notes).toEqual([{ slowReason: 'provider-pacing' }]);
  });
});
