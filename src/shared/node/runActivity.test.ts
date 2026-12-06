import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import {
  RUN_ACTIVITY_INTERVAL_MS,
  noteRunActivity,
  runActivityReporter,
  throttledReporter,
  withRunActivity,
} from './runActivity.js';
import { onLines } from './lines.js';
import type { ImportProgressReport } from '../web/importProgress.js';

/** A clock and timer the test moves by hand. */
function fakeTime(start = 0) {
  let at = start;
  let pending: { fn: () => void; due: number } | null = null;
  return {
    now: () => at,
    timer: {
      set(fn: () => void, ms: number) {
        pending = { fn, due: at + ms };
        return pending;
      },
      clear(h: unknown) {
        if (pending === h) pending = null;
      },
    },
    advance(ms: number) {
      at += ms;
      if (pending && pending.due <= at) {
        const { fn } = pending;
        pending = null;
        fn();
      }
    },
    get scheduled() {
      return pending !== null;
    },
  };
}

describe('throttledReporter', () => {
  it('sends on the first note, then at most once per interval', () => {
    let now = 1_000;
    let sent = 0;
    const report = throttledReporter(
      () => sent++,
      RUN_ACTIVITY_INTERVAL_MS,
      () => now,
    );
    report();
    expect(sent).toBe(1);
    for (let i = 0; i < 100; i++) {
      now += 10;
      report();
    }
    // 1,000 ms later: still inside the first interval.
    expect(sent).toBe(1);
    now = 1_000 + RUN_ACTIVITY_INTERVAL_MS - 1;
    report();
    expect(sent).toBe(1);
    now = 1_000 + RUN_ACTIVITY_INTERVAL_MS;
    report();
    expect(sent).toBe(2);
    now += RUN_ACTIVITY_INTERVAL_MS * 3;
    report();
    report();
    expect(sent).toBe(3);
  });
});

describe('throttledReporter with typed notes', () => {
  it('sends the latest merged snapshot at most once per interval', () => {
    const t = fakeTime(1_000);
    const sent: (ImportProgressReport[] | undefined)[] = [];
    const report = throttledReporter((r) => sent.push(r), RUN_ACTIVITY_INTERVAL_MS, t.now, t.timer);
    report({ step: 'reading', read: { noun: 'messages', count: 10 } });
    t.advance(1_000);
    report({ read: { count: 20 } });
    t.advance(1_000);
    report({ read: { count: 30 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.[0]?.progress.read.count).toBe(10);
    t.advance(3_000);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual([
      { accountId: null, progress: { step: 'reading', read: { noun: 'messages', count: 30 } } },
    ]);
    expect(t.scheduled).toBe(false);
  });

  it('a bare call sends liveness without reports', () => {
    const t = fakeTime();
    const sent: (ImportProgressReport[] | undefined)[] = [];
    const report = throttledReporter((r) => sent.push(r), RUN_ACTIVITY_INTERVAL_MS, t.now, t.timer);
    report();
    expect(sent).toEqual([undefined]);
    report();
    expect(t.scheduled).toBe(false);
  });

  it('keeps one snapshot per account', () => {
    const t = fakeTime();
    const sent: (ImportProgressReport[] | undefined)[] = [];
    const report = throttledReporter((r) => sent.push(r), RUN_ACTIVITY_INTERVAL_MS, t.now, t.timer);
    report({ accountId: 'a', step: 'reading', read: { noun: 'messages', count: 1 } });
    report({ accountId: 'b', step: 'reading', read: { noun: 'messages', count: 7 } });
    report({ accountId: 'a', read: { count: 2 } });
    t.advance(RUN_ACTIVITY_INTERVAL_MS);
    const last = sent.at(-1) ?? [];
    expect(last).toHaveLength(2);
    expect(last.find((r) => r.accountId === 'a')?.progress.read.count).toBe(2);
    expect(last.find((r) => r.accountId === 'b')?.progress.read.count).toBe(7);
  });

  it("a note without an account joins the run's one account", () => {
    const t = fakeTime();
    const sent: (ImportProgressReport[] | undefined)[] = [];
    const report = throttledReporter((r) => sent.push(r), RUN_ACTIVITY_INTERVAL_MS, t.now, t.timer);
    report({ accountId: 'a', step: 'reading', read: { noun: 'messages', count: 1 } });
    report({ slowReason: 'provider-pacing' });
    report.flush();
    expect(sent.at(-1)).toEqual([
      {
        accountId: 'a',
        progress: { step: 'reading', read: { noun: 'messages', count: 1 }, slowReason: 'provider-pacing' },
      },
    ]);
  });

  it('keeps notes that come before the step and noun, and folds them in once those arrive', () => {
    const t = fakeTime();
    const sent: (ImportProgressReport[] | undefined)[] = [];
    const report = throttledReporter((r) => sent.push(r), RUN_ACTIVITY_INTERVAL_MS, t.now, t.timer);
    report({ accountId: 'a', listed: { noun: 'conversations', total: 24 }, of: { done: 6, total: 24 } });
    report({ slowReason: 'provider-pacing' });
    report({ accountId: 'a', step: 'reading', read: { noun: 'messages', count: 3 } });
    report.flush();
    expect(sent.at(-1)).toEqual([
      {
        accountId: 'a',
        progress: {
          step: 'reading',
          read: { noun: 'messages', count: 3 },
          listed: { noun: 'conversations', total: 24 },
          of: { done: 6, total: 24 },
          slowReason: 'provider-pacing',
        },
      },
    ]);
  });

  it('flush sends the pending snapshot now and cancels the trailing send', () => {
    const t = fakeTime();
    const sent: (ImportProgressReport[] | undefined)[] = [];
    const report = throttledReporter((r) => sent.push(r), RUN_ACTIVITY_INTERVAL_MS, t.now, t.timer);
    report({ step: 'reading', read: { noun: 'events', count: 1 } });
    report({ read: { count: 4 } });
    expect(t.scheduled).toBe(true);
    report.flush();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.[0]?.progress.read.count).toBe(4);
    expect(t.scheduled).toBe(false);
    report.flush();
    expect(sent).toHaveLength(2);
  });

  it('notes reach the run reporter through noteRunActivity', () => {
    const notes: unknown[] = [];
    withRunActivity(
      (note) => notes.push(note),
      () => {
        noteRunActivity({ step: 'reading', read: { noun: 'notes', count: 1 } });
        noteRunActivity();
      },
    );
    expect(notes).toEqual([{ step: 'reading', read: { noun: 'notes', count: 1 } }, undefined]);
  });
});

describe('run activity context', () => {
  it('notes go to the run they happen in, across awaits, and nowhere outside a run', async () => {
    const a: string[] = [];
    const b: string[] = [];
    noteRunActivity(); // outside any run: nothing, no throw
    expect(runActivityReporter()).toBeTypeOf('function');
    await Promise.all([
      withRunActivity(
        () => a.push('a'),
        async () => {
          await new Promise((r) => setTimeout(r, 5));
          noteRunActivity();
        },
      ),
      withRunActivity(
        () => b.push('b'),
        async () => {
          noteRunActivity();
          await new Promise((r) => setTimeout(r, 1));
          noteRunActivity();
        },
      ),
    ]);
    expect(a).toEqual(['a']);
    expect(b).toEqual(['b', 'b']);
  });

  it('a helper stream set up inside a run reports each line to that run', () => {
    const notes: number[] = [];
    const stream = new PassThrough();
    const lines: string[] = [];
    withRunActivity(
      () => notes.push(1),
      () => onLines(stream, (line) => lines.push(line)),
    );
    // Data arrives later, outside the run's synchronous scope.
    stream.write('{"a":1}\n{"b":');
    stream.write('2}\n');
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
    expect(notes).toHaveLength(2);
  });

  it('a stream set up outside any run reports nothing', () => {
    const stream = new PassThrough();
    const lines: string[] = [];
    onLines(stream, (line) => lines.push(line));
    withRunActivity(
      () => {
        throw new Error('must not be called');
      },
      () => stream.write('x\n'),
    );
    expect(lines).toEqual(['x']);
  });
});
