import { afterEach, describe, expect, it } from 'vitest';
import type { GmailTokens } from './auth.js';
import { GogRunner, type GogRunResult, type GogSpawnFn } from './gog-process.js';
import {
  GOG_FETCH_CONCURRENCY,
  ProcessBudget,
  gogProcessBudget,
  setGogProcessBudgetForTests,
} from './gogProcessBudget.js';

const tokens: GmailTokens = {
  accessToken: 'ya29.test-access',
  refreshToken: '1//test-refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: 'https://www.googleapis.com/auth/gmail.readonly',
};

/** A spawn that counts live children and finishes each on the next macrotask. */
function countingSpawn(state: { live: number; peak: number }, fail = false): GogSpawnFn {
  return async () => {
    state.live++;
    state.peak = Math.max(state.peak, state.live);
    await new Promise((r) => setTimeout(r, 1));
    state.live--;
    if (fail) throw new Error('spawn exploded');
    return { stdout: '{"ok":true}', stderr: '', code: 0 } satisfies GogRunResult;
  };
}

const runner = (spawnFn: GogSpawnFn): GogRunner =>
  new GogRunner({
    credentials: { clientId: 'client-id', clientSecret: 'client-secret' },
    tokens,
    binaryPath: '/nonexistent/gog',
    gogHome: '/nonexistent/gog-home',
    spawnFn,
    flags: [],
  });

const original = gogProcessBudget();
afterEach(() => setGogProcessBudgetForTests(original));

describe('gog process budget (show-import-progress D6)', () => {
  it('is the Gmail fetch concurrency, 10', () => {
    expect(GOG_FETCH_CONCURRENCY).toBe(10);
  });

  it('never holds more than 10 processes across two runners', async () => {
    setGogProcessBudgetForTests(new ProcessBudget(10));
    const state = { live: 0, peak: 0 };
    const a = runner(countingSpawn(state));
    const b = runner(countingSpawn(state));
    await Promise.all([
      ...Array.from({ length: 15 }, () => a.run(['x'], 'x')),
      ...Array.from({ length: 15 }, () => b.run(['x'], 'x')),
    ]);
    expect(state.peak).toBe(10);
  });

  it('one runner alone still reaches 10', async () => {
    setGogProcessBudgetForTests(new ProcessBudget(10));
    const state = { live: 0, peak: 0 };
    const a = runner(countingSpawn(state));
    await Promise.all(Array.from({ length: 15 }, () => a.run(['x'], 'x')));
    expect(state.peak).toBe(10);
  });

  it('an aborted waiter leaves the queue and rejects with AbortError', async () => {
    const budget = new ProcessBudget(1);
    const release = await budget.acquire();
    const abort = new AbortController();
    const waiting = budget.acquire(abort.signal);
    abort.abort();
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
    const next = budget.acquire();
    release();
    const releaseNext = await next;
    releaseNext();
  });

  it('a slot is released when spawn throws', async () => {
    const budget = new ProcessBudget(1);
    setGogProcessBudgetForTests(budget);
    const state = { live: 0, peak: 0 };
    await expect(runner(countingSpawn(state, true)).run(['x'], 'x')).rejects.toThrow('spawn exploded');
    const release = await budget.acquire();
    release();
  });
});
