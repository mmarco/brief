import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createConnectionVerification,
  type VerificationIdentity,
  type VerificationOutcome,
} from './connectionVerification';

const ada: VerificationIdentity = { provider: 'google', accountKey: 'ada@example.com', generation: 1 };
const ben: VerificationIdentity = { provider: 'google', accountKey: 'ben@example.com', generation: 1 };
const flush = async (): Promise<void> => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};

function harness(
  identities: VerificationIdentity[],
  verify: (identity: VerificationIdentity, signal: AbortSignal) => Promise<VerificationOutcome>,
) {
  const results: Array<{ identity: VerificationIdentity; outcome: VerificationOutcome; token: number }> = [];
  const queue = createConnectionVerification({
    list: () => identities,
    verify,
    onResult: (identity, outcome, token) => results.push({ identity, outcome, token }),
    random: () => 0.5,
  });
  return {
    queue,
    results,
    setIdentities: (next: VerificationIdentity[]) => {
      identities = next;
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});
afterEach(() => vi.useRealTimers());

describe('connection verification queue', () => {
  it('keeps a busy identity checking until the browser has a free turn', async () => {
    const verify = vi
      .fn<() => Promise<VerificationOutcome>>()
      .mockResolvedValueOnce('busy')
      .mockResolvedValue('verified');
    const h = harness([ada], verify);
    h.queue.start();
    await flush();
    expect(h.queue.status(ada)).toBe('checking');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(h.queue.status(ada)).toBe('verified');
    h.queue.stop();
  });

  it('retries when durable result reconciliation fails before publishing verification', async () => {
    let attempts = 0;
    const queue = createConnectionVerification({
      list: () => [ada],
      verify: async () => 'verified',
      random: () => 0.5,
      onResult: () => {
        if (++attempts === 1) throw new Error('db-busy');
      },
    });
    queue.start();
    await flush();
    expect(queue.status(ada)).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.status(ada)).toBe('verified');
    expect(attempts).toBe(2);
    queue.stop();
  });

  it('publishes verified only after the result has reconciled the warning', async () => {
    let reconciled = false;
    const snapshots: Array<{ status: string | null; reconciled: boolean }> = [];
    const queue = createConnectionVerification({
      list: () => [ada],
      verify: async () => 'verified',
      onResult: () => {
        reconciled = true;
      },
      changed: () => snapshots.push({ status: queue.status(ada), reconciled }),
    });
    queue.start();
    await flush();
    expect(snapshots).toEqual([
      { status: 'checking', reconciled: false },
      { status: 'verified', reconciled: true },
    ]);
    queue.stop();
  });

  it('marks launch identities as checking synchronously and verifies only one at a time', async () => {
    const finish: Array<(outcome: VerificationOutcome) => void> = [];
    const calls: string[] = [];
    const h = harness([ada, ada, ben], (identity) => {
      calls.push(identity.accountKey);
      return new Promise((resolve) => finish.push(resolve));
    });
    h.queue.start();
    expect(h.queue.status(ada)).toBe('checking');
    expect(h.queue.status(ben)).toBe('checking');
    await flush();
    expect(calls).toEqual(['ada@example.com']);
    finish[0]?.('verified');
    await flush();
    expect(calls).toEqual(['ada@example.com', 'ben@example.com']);
    finish[1]?.('verified');
    await flush();
    expect(h.queue.status(ada)).toBe('verified');
    expect(h.queue.status(ben)).toBe('verified');
    expect(h.results.map((result) => result.outcome)).toEqual(['verified', 'verified']);
    h.queue.stop();
  });

  it('checks again after 30 idle minutes and postpones the check after activity', async () => {
    const calls: number[] = [];
    const h = harness([ada], async () => {
      calls.push(Date.now());
      return 'verified';
    });
    h.queue.start();
    await flush();
    expect(calls).toEqual([0]);
    await vi.advanceTimersByTimeAsync(20 * 60_000);
    h.queue.activity(ada);
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(calls).toEqual([0]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([0, 50 * 60_000]);
    h.queue.stop();
  });

  it('uses backoff for unavailable reads and retries silently', async () => {
    const calls: number[] = [];
    const h = harness([ada], async () => {
      calls.push(Date.now());
      return calls.length < 3 ? 'unavailable' : 'verified';
    });
    h.queue.start();
    await flush();
    expect(h.queue.status(ada)).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual([0, 60_000]);
    expect(h.queue.status(ada)).toBe('unavailable');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(calls).toEqual([0, 60_000, 6 * 60_000]);
    expect(h.queue.status(ada)).toBe('verified');
    h.queue.stop();
  });

  it('coalesces wake requests during an active check and verifies an unresolved account promptly', async () => {
    let finish: ((outcome: VerificationOutcome) => void) | undefined;
    let calls = 0;
    const h = harness([ada], () => {
      calls++;
      return calls === 1
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve('verified');
    });
    h.queue.start();
    await flush();
    h.queue.wake();
    h.queue.wake();
    expect(calls).toBe(1);
    finish?.('unavailable');
    await flush();
    expect(calls).toBe(2);
    expect(h.queue.status(ada)).toBe('verified');
    h.queue.stop();
  });

  it('accepts newer exact-identity activity and drops an older probe result', async () => {
    let finish: ((outcome: VerificationOutcome) => void) | undefined;
    let probeSignal: AbortSignal | undefined;
    const h = harness(
      [ada],
      (_identity, signal) =>
        new Promise((resolve) => {
          probeSignal = signal;
          finish = resolve;
        }),
    );
    h.queue.start();
    await flush();
    h.queue.activity(ada);
    expect(probeSignal?.aborted).toBe(true);
    finish?.('sign-in-needed');
    await flush();
    expect(h.queue.status(ada)).toBe('verified');
    expect(h.results.map((result) => result.outcome)).toEqual(['verified']);
    h.queue.stop();
  });

  it('fences a replaced generation from an in-flight result', async () => {
    let finish: ((outcome: VerificationOutcome) => void) | undefined;
    const h = harness(
      [ada],
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    h.queue.start();
    await flush();
    h.setIdentities([{ ...ada, generation: 2 }]);
    h.queue.reconcile();
    finish?.('verified');
    await flush();
    expect(h.results).toEqual([]);
    expect(h.queue.status(ada)).toBeNull();
    h.queue.invalidate({ ...ada, generation: 2 });
    expect(h.queue.status({ ...ada, generation: 2 })).toBeNull();
    h.queue.stop();
  });

  it('does not apply a result after shutdown and cancels scheduled checks', async () => {
    let finish: ((outcome: VerificationOutcome) => void) | undefined;
    const h = harness(
      [ada],
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    h.queue.start();
    await flush();
    h.queue.stop();
    finish?.('verified');
    await flush();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.results).toEqual([]);
    expect(h.queue.status(ada)).toBeNull();
  });
});

it('starts six independent checks with provider fairness and coalesces manual requests', async () => {
  const ids: VerificationIdentity[] = ['a', 'b', 'c'].map((accountKey) => ({ ...ada, provider: 'slack', accountKey }));
  ids.push(ada, ...(['apple', 'microsoft', 'whatsapp'] as const).map((provider) => ({ ...ben, provider })));
  const calls: VerificationIdentity[] = [];
  const done: Array<(result: VerificationOutcome) => void> = [];
  const h = harness(
    [...ids, ada],
    (id) =>
      new Promise((resolve) => {
        calls.push(id);
        done.push(resolve);
      }),
  );
  h.queue.start();
  await flush();
  expect(calls).toHaveLength(6);
  expect(new Set(calls.slice(0, 5).map((x) => x.provider)).size).toBe(5);
  h.queue.check();
  done[0]?.('verified');
  await flush();
  expect(calls).toHaveLength(7);
  expect(new Set(calls.map((x) => x.accountKey + x.provider)).size).toBe(7);
  done.forEach((resolve) => resolve('verified'));
  await h.queue.firstPass();
  h.queue.stop();
});

it('checks six isolated identities in one two-second round and honors provider delays', async () => {
  const ids: VerificationIdentity[] = [
    ada,
    ...(['microsoft', 'apple', 'whatsapp', 'slack'] as const).map((provider) => ({ ...ada, provider })),
    { ...ben, provider: 'slack' },
  ];
  const verify = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return 'verified' as const;
  });
  const h = harness(ids, verify);
  h.queue.start();
  await vi.advanceTimersByTimeAsync(2000);
  expect(h.results).toHaveLength(6);
  h.queue.stop();
  const serialStart = Date.now();
  for (const id of ids) {
    const single = harness([id], verify);
    single.queue.start();
    await vi.advanceTimersByTimeAsync(2000);
    expect(single.results).toHaveLength(1);
    single.queue.stop();
  }
  expect(Date.now() - serialStart).toBe(12000);
  const until = Date.now() + 60000;
  const q = createConnectionVerification({ list: () => [ada], verify, cooldown: () => until });
  q.start();
  q.check();
  q.wake();
  expect(q.timing(ada)?.retryAt).toBe(until);
  await vi.advanceTimersByTimeAsync(59999);
  expect(verify).toHaveBeenCalledTimes(12);
  await vi.advanceTimersByTimeAsync(1);
  expect(verify).toHaveBeenCalledTimes(13);
  q.stop();
});

it('does not keep showing a stale success when the idle refresh times out', async () => {
  const h = harness([ada], vi.fn().mockResolvedValueOnce('verified').mockResolvedValue('unavailable'));
  h.queue.start();
  await flush();
  await vi.advanceTimersByTimeAsync(30 * 60_000);
  expect(h.queue.status(ada)).toBe('unavailable');
  expect(h.queue.timing(ada)).toEqual({ verifiedAt: 0, retryAt: 31 * 60_000 });
  h.queue.stop();
});
