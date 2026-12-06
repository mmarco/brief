/** reclaim-profile-storage: main's launch step and the routine schedule, with fakes. */
import { describe, expect, it } from 'vitest';
import { COMPACT_MIN_BYTES, type StorageFacts, type StorageMaintenanceResult } from '../../db/profileStorage.js';
import {
  COMPACT_DEADLINE_MS,
  COMPACT_RETRY_MS,
  ROUTINE_FIRST_DELAY_MS,
  ROUTINE_FOLLOWUP_MS,
  ROUTINE_INTERVAL_MS,
  compactAtBoot,
  createStorageRoutine,
  readCompactionMemory,
  type BootCompactionDeps,
  type CompactionMemory,
} from './storageMaintenance.js';

const GB = 1024 * 1024 * 1024;
const NOW = 1_790_000_000_000;
/** Let the routine's dispatch hop (Promise.resolve().then) and settled replies run. */
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
const facts = (over: Partial<StorageFacts> = {}): StorageFacts => ({
  pageSize: 4096,
  pageCount: GB / 4096,
  freePages: 0,
  mode: 'none',
  bytes: GB,
  freeBytes: 0,
  ...over,
});
const result = (outcome: StorageMaintenanceResult['outcome'], after = facts()): StorageMaintenanceResult => ({
  mode: 'compact',
  outcome,
  pruned: 7,
  walRetained: false,
  before: facts(),
  after,
  durationMs: 1234,
});

function harness(over: Partial<BootCompactionDeps> = {}) {
  const seen = {
    opened: 0,
    closed: 0,
    maintained: [] as unknown[],
    lines: [] as string[],
    memory: null as CompactionMemory | null,
    abandoned: 0,
  };
  const deps: BootCompactionDeps = {
    facts: () => facts(),
    estimate: () => COMPACT_MIN_BYTES,
    freeDiskBytes: async () => 10 * GB,
    minBytes: () => undefined,
    memory: () => seen.memory,
    remember: (memory) => {
      seen.memory = memory;
    },
    inProcess: () => false,
    now: () => NOW,
    abandon: async () => {
      seen.abandoned += 1;
    },
    maintain: async (options) => {
      seen.maintained.push(options);
      return result('compacted', facts({ bytes: GB / 2, mode: 'incremental' }));
    },
    showWindow: () => {
      seen.opened += 1;
      return {
        close: () => {
          seen.closed += 1;
        },
      };
    },
    quitting: () => false,
    log: (line) => {
      seen.lines.push(line);
    },
    ...over,
  };
  return { deps, seen };
}

describe('compactAtBoot', () => {
  it('compacts behind the window, closes it, and logs sizes without a path', async () => {
    const { deps, seen } = harness();
    expect(await compactAtBoot(deps)).toBe('compacted');
    expect(seen).toMatchObject({ opened: 1, closed: 1, maintained: [{ mode: 'compact', freeDiskBytes: 10 * GB }] });
    expect(seen.lines).toEqual(['[storage] compaction done before=1024MB after=512MB receipts=7 ms=1234']);
    expect(seen.lines.join(' ')).not.toMatch(/[/\\]/);
  });

  it('does nothing, and asks the worker nothing, for a file that is already incremental', async () => {
    const { deps, seen } = harness({ facts: () => facts({ mode: 'incremental' }) });
    expect(await compactAtBoot(deps)).toBe('not-needed');
    expect(seen).toMatchObject({ opened: 0, maintained: [], lines: [] });
  });

  it('opens no window when there is too little to reclaim', async () => {
    const { deps, seen } = harness({ estimate: () => COMPACT_MIN_BYTES - 1 });
    expect(await compactAtBoot(deps)).toBe('skip-small');
    expect(seen).toMatchObject({ opened: 0, maintained: [] });
  });

  it('opens no window when the disk cannot hold the rewrite', async () => {
    const { deps, seen } = harness({ freeDiskBytes: async () => GB });
    expect(await compactAtBoot(deps)).toBe('skip-disk');
    expect(seen).toMatchObject({ opened: 0, maintained: [] });
    expect(seen.lines[0]).toMatch(/^\[storage\] compaction skip-disk /);
  });

  it("passes a dev build's lowered threshold to the decision and the worker", async () => {
    const { deps, seen } = harness({ estimate: () => 4096, minBytes: () => 4096 });
    expect(await compactAtBoot(deps)).toBe('compacted');
    expect(seen.maintained).toEqual([{ mode: 'compact', freeDiskBytes: 10 * GB, minBytes: 4096 }]);
  });

  it.each(['skip-small', 'skip-disk', 'busy', 'disk-space', 'failed'] as const)(
    'closes the window and continues when the worker replies %s',
    async (outcome) => {
      const { deps, seen } = harness({ maintain: async () => result(outcome) });
      expect(await compactAtBoot(deps)).toBe(outcome);
      expect(seen).toMatchObject({ opened: 1, closed: 1 });
      expect(seen.lines[0]).toBe(`[storage] compaction ${outcome} size=1024MB receipts=7 ms=1234`);
    },
  );

  it('treats a rejected request as a failure, closing the window', async () => {
    const { deps, seen } = harness({
      maintain: async () => {
        throw new Error('worker exited');
      },
    });
    expect(await compactAtBoot(deps)).toBe('failed');
    expect(seen).toMatchObject({ opened: 1, closed: 1, lines: ['[storage] compaction failed request-failed'] });
  });

  it('reports interrupted when Brief is quitting, so the caller opens no main window', async () => {
    let quitting = false;
    const rejected = harness({
      maintain: async () => {
        quitting = true;
        throw new Error('killed');
      },
      quitting: () => quitting,
    });
    expect(await compactAtBoot(rejected.deps)).toBe('interrupted');
    expect(rejected.seen).toMatchObject({ opened: 1, closed: 1, lines: [] });
    quitting = false;
    const replied = harness({
      maintain: async () => {
        quitting = true;
        return result('compacted');
      },
      quitting: () => quitting,
    });
    expect(await compactAtBoot(replied.deps)).toBe('interrupted');
  });

  // Value: protects=a quit that lands during the disk read opens no window and forks no worker; fails_when=quitting is checked only after the worker replies; why_new=the quit tests all begin the request; seam=quitting flips inside freeDiskBytes
  it('reports interrupted when quit lands during the disk read, before any window', async () => {
    let quitting = false;
    const { deps, seen } = harness({
      freeDiskBytes: async () => {
        quitting = true;
        return 10 * GB;
      },
      quitting: () => quitting,
    });
    expect(await compactAtBoot(deps)).toBe('interrupted');
    expect(seen).toMatchObject({ opened: 0, maintained: [], lines: [] });
  });

  // Value: protects=a failed rewrite is remembered and not retried for a week, so a deterministic failure never costs minutes at every launch; a success or a skip forgets it; fails_when=the memory is not consulted, not written on failure, or not cleared; why_new=the adversarial review found the unbounded retry; seam=memory/remember/now fakes
  it('remembers a failed compaction and skips the next launches for a week, forgetting it on success', async () => {
    const failed = harness({ maintain: async () => result('disk-space') });
    expect(await compactAtBoot(failed.deps)).toBe('disk-space');
    expect(failed.seen.memory).toEqual({ failedAt: NOW, outcome: 'disk-space' });

    const soon = harness({ memory: () => ({ failedAt: NOW - COMPACT_RETRY_MS + 1, outcome: 'disk-space' }) });
    expect(await compactAtBoot(soon.deps)).toBe('skip-recent-failure');
    expect(soon.seen).toMatchObject({
      opened: 0,
      maintained: [],
      lines: ['[storage] compaction skip-recent-failure last=disk-space'],
    });

    const later = harness({ memory: () => ({ failedAt: NOW - COMPACT_RETRY_MS, outcome: 'disk-space' }) });
    expect(await compactAtBoot(later.deps)).toBe('compacted');
    expect(later.seen.memory).toBeNull();

    const future = harness({ memory: () => ({ failedAt: NOW + 10 * COMPACT_RETRY_MS, outcome: 'busy' }) });
    expect(await compactAtBoot(future.deps)).toBe('compacted'); // a clock that was ahead never locks compaction out

    const skipped = harness({
      memory: () => ({ failedAt: NOW - 2 * COMPACT_RETRY_MS, outcome: 'busy' }),
      estimate: () => 1,
    });
    expect(await compactAtBoot(skipped.deps)).toBe('skip-small');
    expect(skipped.seen.memory).toBeNull();

    const rejected = harness({
      maintain: async () => {
        throw new Error('killed');
      },
    });
    expect(await compactAtBoot(rejected.deps)).toBe('failed');
    expect(rejected.seen.memory).toEqual({ failedAt: NOW, outcome: 'request-failed' });

    expect(readCompactionMemory(null)).toBeNull();
    expect(readCompactionMemory('{"failedAt":"x"}')).toBeNull();
    expect(readCompactionMemory('not json')).toBeNull();
    expect(readCompactionMemory('{"failedAt":5,"outcome":"busy"}')).toEqual({ failedAt: 5, outcome: 'busy' });
  });

  // Value: protects=a wedged worker never holds the window: the deadline kills it, boot goes on with a remembered timed-out failure; fails_when=the watchdog is missing, fires on success, or its failure is not remembered; why_new=Codex adversarial P1; seam=injected timers and abandon
  it('kills the worker and opens Brief when the rewrite passes its deadline, and never fires on a finished one', async () => {
    const timers: Array<{ run: () => void; ms: number }> = [];
    let cleared = 0;
    let reject: (e: Error) => void = () => undefined;
    const stuck = harness({
      maintain: () =>
        new Promise((_, r) => {
          reject = r;
        }),
      abandon: async () => {
        stuck.seen.abandoned += 1;
        reject(new Error('killed'));
      },
      setTimer: (run, ms) => {
        timers.push({ run, ms });
        return timers.length;
      },
      clearTimer: () => {
        cleared += 1;
      },
    });
    const pending = compactAtBoot(stuck.deps);
    await tick();
    expect(timers.map((t) => t.ms)).toEqual([COMPACT_DEADLINE_MS]);
    timers[0]!.run();
    expect(await pending).toBe('failed');
    expect(stuck.seen).toMatchObject({
      abandoned: 1,
      closed: 1,
      memory: { failedAt: NOW, outcome: 'timed-out' },
      lines: ['[storage] compaction failed timed-out'],
    });
    expect(cleared).toBe(1);

    const fine = harness({
      setTimer: (run, ms) => {
        timers.push({ run, ms });
        return 0;
      },
      clearTimer: () => {
        cleared += 1;
      },
    });
    expect(await compactAtBoot(fine.deps)).toBe('compacted');
    expect(fine.seen.abandoned).toBe(0);
    expect(cleared).toBe(2);
  });

  // Value: protects=the in-process escape hatch never forks a worker for a rewrite that would then fail at every launch; fails_when=inProcess is ignored; why_new=new switch; seam=inProcess fake
  it('skips the rewrite, with a log line, when backfills run in-process', async () => {
    const { deps, seen } = harness({ inProcess: () => true });
    expect(await compactAtBoot(deps)).toBe('skip-in-process');
    expect(seen).toMatchObject({ opened: 0, maintained: [], lines: ['[storage] compaction skip-in-process'] });
  });

  it('says when a reader kept the write-ahead log after the rewrite', async () => {
    const { deps, seen } = harness({
      maintain: async () => ({
        ...result('compacted', facts({ bytes: GB / 2, mode: 'incremental' })),
        walRetained: true,
      }),
    });
    expect(await compactAtBoot(deps)).toBe('compacted');
    expect(seen.lines[0]).toMatch(/ wal-retained$/);
  });

  it('never throws when the facts or the disk cannot be read', async () => {
    expect(
      await compactAtBoot(
        harness({
          facts: () => {
            throw new Error('x');
          },
        }).deps,
      ),
    ).toBe('failed');
    expect(
      await compactAtBoot(
        harness({
          freeDiskBytes: async () => {
            throw new Error('x');
          },
        }).deps,
      ),
    ).toBe('failed');
  });
});

describe('createStorageRoutine', () => {
  function clock() {
    const timers: Array<{ run: () => void; ms: number; live: boolean }> = [];
    const calls: unknown[] = [];
    let settle: (() => void) | null = null;
    const routine = createStorageRoutine({
      maintain: (options) => {
        calls.push(options);
        return new Promise((resolve) => {
          settle = () => resolve({ ...result('not-needed'), mode: 'routine', pruned: 0 });
        });
      },
      log: () => undefined,
      setTimer: (run, ms) => {
        const t = { run, ms, live: true };
        timers.push(t);
        return t;
      },
      clearTimer: (handle) => {
        (handle as { live: boolean }).live = false;
      },
    });
    const fire = (): void => {
      const t = timers.filter((x) => x.live).at(-1)!;
      t.live = false;
      t.run();
    };
    // The dispatch hops a microtask before maintain runs, so let it start before settling it.
    return {
      routine,
      timers,
      calls,
      fire,
      finish: async () => {
        await tick();
        settle?.();
        await tick();
      },
    };
  }

  it('runs once after the first delay, then once a day', async () => {
    const { routine, timers, calls, fire, finish } = clock();
    routine.start();
    routine.start();
    expect(timers.map((t) => t.ms)).toEqual([ROUTINE_FIRST_DELAY_MS]);
    expect(calls).toEqual([]);
    fire();
    await tick();
    expect(calls).toEqual([{ mode: 'routine' }]);
    expect(timers.at(-1)!.ms).toBe(ROUTINE_INTERVAL_MS);
    await finish();
    fire();
    await tick();
    expect(calls).toHaveLength(2);
  });

  // Value: protects=a deletion during a pass is never dropped: its space is returned by one more pass when the current one ends, not at the next daily tick; fails_when=afterDeletion returns silently while running, or every queued deletion starts its own pass; why_new=the earlier test accepted the dropped pass; seam=none
  it('runs after a data deletion, one pass at a time, and once more for deletions that arrived during a pass', async () => {
    const { routine, calls, finish } = clock();
    routine.start();
    routine.afterDeletion();
    routine.afterDeletion();
    routine.afterDeletion();
    await tick();
    expect(calls).toHaveLength(1);
    await finish();
    expect(calls).toHaveLength(2);
    await finish();
    expect(calls).toHaveLength(2);
    routine.afterDeletion();
    await tick();
    expect(calls).toHaveLength(3);
  });

  // Value: protects=a failed or rejected routine pass is logged without a path and never wedges later passes; fails_when=running is not reset after a rejection, or quiet outcomes start logging; why_new=the clock harness discards log lines and only resolves; seam=none
  it('logs what a pass did, stays quiet when nothing was needed, and runs again after a rejected pass', async () => {
    const lines: string[] = [];
    const replies: Array<() => Promise<StorageMaintenanceResult>> = [
      async () => ({ ...result('reclaimed', facts({ bytes: GB / 4 })), mode: 'routine' }),
      async () => ({ ...result('not-needed'), mode: 'routine', pruned: 0 }),
      async () => ({ ...result('not-needed'), mode: 'routine', pruned: 3 }),
      async () => ({ ...result('busy'), mode: 'routine', pruned: 0 }),
      async () => {
        throw new Error('worker exited at /Users/someone/brief.db');
      },
      async () => ({ ...result('not-needed'), mode: 'routine', pruned: 0 }),
    ];
    let calls = 0;
    const routine = createStorageRoutine({
      maintain: () => replies[calls++]!(),
      log: (line) => {
        lines.push(line);
      },
      setTimer: () => ({}),
      clearTimer: () => undefined,
    });
    routine.start();
    for (let i = 0; i < replies.length; i++) {
      routine.afterDeletion();
      await new Promise((r) => setImmediate(r));
    }
    expect(calls).toBe(replies.length);
    expect(lines).toEqual([
      '[storage] routine reclaimed before=1024MB after=256MB receipts=7 ms=1234',
      '[storage] routine not-needed before=1024MB after=1024MB receipts=3 ms=1234',
      '[storage] routine busy',
      '[storage] routine failed request-failed',
    ]);
    expect(lines.join(' ')).not.toMatch(/[/\\]/);
  });

  // Value: protects=a synchronous throw from forking the worker is logged and never wedges the routine; fails_when=dispatch happens outside the promise chain; why_new=Codex adversarial P2; seam=a maintain that throws instead of rejecting
  it('survives a maintain that throws synchronously, and runs the next pass', async () => {
    const lines: string[] = [];
    let calls = 0;
    const routine = createStorageRoutine({
      maintain: () => {
        calls += 1;
        if (calls === 1) throw new Error('fork failed');
        return Promise.resolve({ ...result('not-needed'), mode: 'routine', pruned: 0 });
      },
      log: (line) => {
        lines.push(line);
      },
      setTimer: () => 0,
      clearTimer: () => undefined,
    });
    routine.start();
    routine.afterDeletion();
    await new Promise((r) => setImmediate(r));
    expect(lines).toEqual(['[storage] routine failed request-failed']);
    routine.afterDeletion();
    await new Promise((r) => setImmediate(r));
    expect(calls).toBe(2);
  });

  // Value: protects=a deletion schedules one more pass after the search index rows go, so that space does not wait for the daily tick; fails_when=the follow-up timer is missing or survives stop; why_new=Codex adversarial P2; seam=the fake clock
  it('runs a follow-up pass after a deletion, once, and drops it on stop', async () => {
    const { routine, timers, calls, finish } = clock();
    routine.start();
    routine.afterDeletion();
    await finish();
    expect(timers.filter((t) => t.live).map((t) => t.ms)).toEqual([ROUTINE_FIRST_DELAY_MS, ROUTINE_FOLLOWUP_MS]);
    routine.afterDeletion();
    await finish();
    expect(timers.filter((t) => t.live && t.ms === ROUTINE_FOLLOWUP_MS)).toHaveLength(1);
    const followUp = timers.filter((t) => t.live && t.ms === ROUTINE_FOLLOWUP_MS)[0]!;
    followUp.live = false;
    followUp.run();
    await tick();
    expect(calls).toHaveLength(3);
    await finish();
    routine.afterDeletion();
    routine.stop();
    expect(timers.some((t) => t.live)).toBe(false);
  });

  it('sends nothing after stop, and resumes on start', async () => {
    const { routine, timers, calls, fire } = clock();
    routine.start();
    routine.stop();
    expect(timers.every((t) => !t.live)).toBe(true);
    routine.afterDeletion();
    await tick();
    expect(calls).toEqual([]);
    routine.start();
    fire();
    await tick();
    expect(calls).toHaveLength(1);
  });
});

describe('compactMinBytesOverride', () => {
  it('is read only in a dev build, and only as a positive whole number', async () => {
    const { compactMinBytesOverride } = await import('./storageMaintenance.js');
    expect(compactMinBytesOverride({ BRIEF_STORAGE_COMPACT_MIN_BYTES: '4096' }, true)).toBe(4096);
    expect(compactMinBytesOverride({ BRIEF_STORAGE_COMPACT_MIN_BYTES: '4096' }, false)).toBeUndefined();
    for (const bad of ['', '0', '-1', '1.5', '1e9', 'abc'])
      expect(compactMinBytesOverride({ BRIEF_STORAGE_COMPACT_MIN_BYTES: bad }, true)).toBeUndefined();
    expect(compactMinBytesOverride({}, true)).toBeUndefined();
  });
});

// native-email-rendering D9: a routine pass hands main the email images it expired, and main deletes their files
// and every orphan.
describe('createStorageRoutine — email images', () => {
  it('passes the expired email image files of a routine pass to afterPass', async () => {
    const passed: string[][] = [];
    let run!: () => void;
    const routine = createStorageRoutine({
      maintain: async () => ({ ...result('reclaimed'), mode: 'routine', pruned: 0, emailImagesExpired: ['aa/aa1'] }),
      log: () => undefined,
      afterPass: (r) => passed.push(r.emailImagesExpired ?? []),
      setTimer: (fn) => {
        run = fn;
        return {};
      },
      clearTimer: () => undefined,
    });
    routine.start();
    run();
    await tick();
    await tick();
    expect(passed).toEqual([['aa/aa1']]);
  });
});
