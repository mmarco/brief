import { withRequestTurns } from './requestTurns';
import { describe, expect, it } from 'vitest';
import { BROWSER_PROVIDERS } from '../../web/browserSession';
import type { Clock } from './clock';
import { pacedRequest, PACING, accountPacer, createPacer } from './pacing';

/** A clock that a test moves by hand. */
class ManualClock implements Clock {
  private time = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();
  private next = 1;
  now(): number {
    return this.time;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, fn });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  pending(): number {
    return this.timers.size;
  }
  async advance(ms: number): Promise<void> {
    const until = this.time + ms;
    for (;;) {
      const due = [...this.timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].fn();
      await Promise.resolve();
    }
    this.time = until;
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** The time at which `beforeRequest` returns, on the manual clock. */
async function startedAt(clock: ManualClock, wait: Promise<void>, step = 10, limit = 1_000_000): Promise<number> {
  let done = false;
  void wait.then(() => (done = true));
  await new Promise((resolve) => setImmediate(resolve));
  let spent = 0;
  while (!done && spent < limit) {
    await clock.advance(step);
    spent += step;
  }
  if (!done) throw new Error('the wait did not end');
  return clock.now();
}

const live = (): AbortSignal => new AbortController().signal;

describe('createPacer', () => {
  it('lets the first request go at once and keeps 2 requests at least delayMs apart', async () => {
    const clock = new ManualClock();
    const pacer = createPacer({ delayMs: 1_000, maxBackoffMs: 8_000, clock });
    expect(await startedAt(clock, pacer.beforeRequest(live()))).toBe(0);
    pacer.succeeded();
    expect(await startedAt(clock, pacer.beforeRequest(live()))).toBe(1_000);
    pacer.succeeded();
    // Time spent in the request counts toward the gap.
    await clock.advance(600);
    expect(await startedAt(clock, pacer.beforeRequest(live()))).toBe(2_000);
  });

  it('doubles the wait on each throttle, up to maxBackoffMs', async () => {
    const clock = new ManualClock();
    const pacer = createPacer({ delayMs: 1_000, maxBackoffMs: 5_000, clock });
    const gaps: number[] = [];
    let last = await startedAt(clock, pacer.beforeRequest(live()));
    for (let i = 0; i < 4; i++) {
      pacer.throttled();
      const at = await startedAt(clock, pacer.beforeRequest(live()));
      gaps.push(at - last);
      last = at;
    }
    expect(gaps).toEqual([2_000, 4_000, 5_000, 5_000]);
  });

  it('waits for retryAfterMs when it is longer than the backoff, and not when it is shorter', async () => {
    const clock = new ManualClock();
    const pacer = createPacer({ delayMs: 1_000, maxBackoffMs: 5_000, clock });
    const first = await startedAt(clock, pacer.beforeRequest(live()));
    pacer.throttled(30_000);
    const second = await startedAt(clock, pacer.beforeRequest(live()), 100);
    expect(second - first).toBe(30_000);
    pacer.throttled(10);
    const third = await startedAt(clock, pacer.beforeRequest(live()));
    expect(third - second).toBe(4_000);
  });

  it('resets the wait after a success', async () => {
    const clock = new ManualClock();
    const pacer = createPacer({ delayMs: 1_000, maxBackoffMs: 8_000, clock });
    let last = await startedAt(clock, pacer.beforeRequest(live()));
    pacer.throttled();
    pacer.throttled();
    last = await startedAt(clock, pacer.beforeRequest(live())).then((at) => {
      expect(at - last).toBe(4_000);
      return at;
    });
    pacer.succeeded();
    expect((await startedAt(clock, pacer.beforeRequest(live()))) - last).toBe(1_000);
  });

  it('ends the wait on an abort, and refuses a signal that is aborted already', async () => {
    const clock = new ManualClock();
    const pacer = createPacer({ delayMs: 1_000, maxBackoffMs: 8_000, clock });
    await startedAt(clock, pacer.beforeRequest(live()));
    const controller = new AbortController();
    const wait = pacer.beforeRequest(controller.signal);
    await new Promise((resolve) => setImmediate(resolve));
    expect(clock.pending()).toBe(1);
    controller.abort();
    await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
    expect(clock.pending()).toBe(0);
    await expect(pacer.beforeRequest(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('serves 1 request at a time: a second caller waits for the gap after the first', async () => {
    const clock = new ManualClock();
    const pacer = createPacer({ delayMs: 1_000, maxBackoffMs: 8_000, clock });
    const a = startedAt(clock, pacer.beforeRequest(live()));
    const b = pacer.beforeRequest(live());
    expect(await a).toBe(0);
    expect(await startedAt(clock, b)).toBe(1_000);
  });
});

describe('PACING', () => {
  it('has a modest delay and a longer maximum backoff for each provider', () => {
    expect(Object.keys(PACING).sort()).toEqual([...BROWSER_PROVIDERS].sort());
    for (const provider of BROWSER_PROVIDERS) {
      const { delayMs, maxBackoffMs } = PACING[provider];
      expect(delayMs).toBeGreaterThanOrEqual(250);
      expect(maxBackoffMs).toBeGreaterThan(delayMs);
    }
  });
});

describe('accountPacer', () => {
  it('keeps throttle state across operations of one account and leaves another account independent', async () => {
    const clock = new ManualClock();
    const port = {};
    const first = accountPacer(port, 'google', 'ada@example.com', clock);
    expect(await startedAt(clock, first.beforeRequest(live()))).toBe(0);
    first.throttled(4_000);

    const same = accountPacer(port, 'google', 'ada@example.com', clock);
    expect(same).toBe(first);
    const other = accountPacer(port, 'google', 'sam@example.com', clock);
    expect(await startedAt(clock, other.beforeRequest(live()))).toBe(0);
    expect(await startedAt(clock, same.beforeRequest(live()))).toBe(4_000);
    same.succeeded();
    expect(await startedAt(clock, first.beforeRequest(live()))).toBe(5_000);
  });
});

it('serializes concurrent calls on one grant and releases failed requests before a retry', async () => {
  const clock = new ManualClock();
  const pacer = createPacer({ delayMs: 0, maxBackoffMs: 10, clock });
  const signal = new AbortController().signal;
  const events: string[] = [];
  const turns = {
    begin: async () => {
      events.push('begin');
    },
    end: () => {
      events.push('end');
    },
  };
  let fail!: () => void;
  const waiting = new Promise<void>((resolve) => {
    fail = resolve;
  });
  const run = (first: boolean) =>
    withRequestTurns(turns, async () => {
      using _request = await pacedRequest(pacer, signal);
      if (first) {
        await waiting;
        throw Error('503');
      }
    });
  const first = run(true).catch(() => {});
  const second = run(false);
  await clock.advance(1);
  expect(events).toEqual(['begin']);
  fail();
  await Promise.all([first, second]);
  expect(events).toEqual(['begin', 'end', 'begin', 'end']);
});
