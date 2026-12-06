import { describe, expect, it } from 'vitest';
import {
  createGmailReadHolds,
  GmailReadHeldError,
  gmailReadGate,
  gmailReadsHeld,
  holdGmailReads,
  onGmailReadsLifted,
  releaseGmailReads,
  waitForGmailReads,
} from './gmailReadHold';

/** A fake clock whose timers run only when `advance` passes them. */
function fakeClock(): {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  advance: (ms: number) => void;
  pending: () => number;
} {
  let at = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { due: number; fn: () => void }>();
  return {
    now: () => at,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { due: at + ms, fn });
      return id;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
    advance: (ms) => {
      at += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].due - b[1].due)) {
        if (timer.due > at || !timers.has(id)) continue;
        timers.delete(id);
        timer.fn();
      }
    },
    pending: () => timers.size,
  };
}

/** Whether `promise` has settled after the microtask queue drains. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true),
  );
  for (let i = 0; i < 5; i++) await Promise.resolve();
  return done;
}

describe('gmail read hold', () => {
  it('resolves at once when the account is not held', async () => {
    const holds = createGmailReadHolds(fakeClock());
    expect(await settled(holds.wait('a'))).toBe(true);
  });

  it('waits while a hold is in force and resolves on release', async () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() + 60_000);
    const waiting = holds.wait('a');
    expect(await settled(waiting)).toBe(false);
    clock.advance(30_000);
    expect(await settled(waiting)).toBe(false);
    holds.release('a');
    expect(await settled(waiting)).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  it('resolves by itself when the hold expires', async () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() + 60_000);
    const waiting = holds.wait('a');
    clock.advance(59_999);
    expect(await settled(waiting)).toBe(false);
    clock.advance(1);
    expect(await settled(waiting)).toBe(true);
    // A wait after the expiry does not wait.
    expect(await settled(holds.wait('a'))).toBe(true);
  });

  it('a hold whose time already passed holds nothing', async () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() - 1);
    expect(await settled(holds.wait('a'))).toBe(true);
    expect(clock.pending()).toBe(0);
  });

  it('holds one account and not another', async () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() + 60_000);
    expect(await settled(holds.wait('b'))).toBe(true);
    expect(await settled(holds.wait('a'))).toBe(false);
  });

  it("rejects with the signal's reason on abort, and an aborted signal rejects at once", async () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() + 60_000);
    const abort = new AbortController();
    const waiting = holds.wait('a', abort.signal);
    const reason = new Error('cancelled');
    abort.abort(reason);
    await expect(waiting).rejects.toBe(reason);
    await expect(holds.wait('a', abort.signal)).rejects.toBe(reason);
    // Unheld, an aborted signal still rejects: the run was cancelled.
    await expect(holds.wait('b', abort.signal)).rejects.toBe(reason);
  });

  it('a later hold extends; untilMs 0 lifts', async () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() + 60_000);
    const waiting = holds.wait('a');
    clock.advance(20_000);
    holds.hold('a', clock.now() + 60_000); // renewed: until is now +80 s from the start
    clock.advance(45_000); // past the first lease
    expect(await settled(waiting)).toBe(false);
    holds.hold('a', 0);
    expect(await settled(waiting)).toBe(true);
    expect(holds.isHeld('a')).toBe(false);
    expect(clock.pending()).toBe(0);
  });

  it('the process registry holds, waits and releases', async () => {
    holdGmailReads('process-key', Date.now() + 60_000);
    const waiting = waitForGmailReads('process-key');
    expect(await settled(waiting)).toBe(false);
    releaseGmailReads('process-key');
    expect(await settled(waiting)).toBe(true);
  });
});

describe('gmailReadGate (the read client beforeSpawn)', () => {
  it('passes while the account is not held, and throws GmailReadHeldError while it is', () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    const gate = gmailReadGate('a', holds);
    expect(() => gate()).not.toThrow();
    holds.hold('a', clock.now() + 60_000);
    expect(() => gate()).toThrow(GmailReadHeldError);
    expect(() => gmailReadGate('b', holds)()).not.toThrow();
    holds.release('a');
    expect(() => gate()).not.toThrow();
  });

  it('passes again once the lease lapses', () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    holds.hold('a', clock.now() + 60_000);
    clock.advance(60_000);
    expect(() => gmailReadGate('a', holds)()).not.toThrow();
  });

  it('the process registry: held, lifted, and the lift is announced', () => {
    const lifted: string[] = [];
    const stop = onGmailReadsLifted((key) => lifted.push(key));
    try {
      holdGmailReads('gate-key', Date.now() + 60_000);
      expect(gmailReadsHeld('gate-key')).toBe(true);
      expect(() => gmailReadGate('gate-key')()).toThrow(GmailReadHeldError);
      releaseGmailReads('gate-key');
      expect(gmailReadsHeld('gate-key')).toBe(false);
      expect(lifted).toEqual(['gate-key']);
    } finally {
      stop();
    }
  });
});

describe('onLift', () => {
  it('announces each end of a hold: release, untilMs 0 and a lapse; nothing for a key never held', () => {
    const clock = fakeClock();
    const holds = createGmailReadHolds(clock);
    const lifted: string[] = [];
    const stop = holds.onLift((key) => lifted.push(key));
    holds.hold('a', clock.now() + 60_000);
    holds.hold('a', clock.now() + 60_000); // a renewal is not a lift
    holds.release('a');
    holds.hold('b', clock.now() + 60_000);
    holds.hold('b', 0);
    holds.hold('c', clock.now() + 10_000);
    clock.advance(10_000);
    holds.release('never');
    expect(lifted).toEqual(['a', 'b', 'c']);
    stop();
    holds.hold('d', clock.now() + 1_000);
    holds.release('d');
    expect(lifted).toEqual(['a', 'b', 'c']);
  });
});
