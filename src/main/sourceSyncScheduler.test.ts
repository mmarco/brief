import { describe, expect, it, vi } from 'vitest';
import {
  SourceSyncScheduler,
  retryDelayMs,
  type SyncClock,
  type SyncDue,
  type SyncLane,
  type SyncSchedulerPort,
  type SyncTrigger,
  type SyncRunResult,
} from './sourceSyncScheduler';

function harness(attempt: SyncSchedulerPort['attempt'] = () => true) {
  let now = 1_000;
  let nextTimer = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: SyncClock = {
    now: () => now,
    random: () => 0.5,
    setTimeout: (fn, delay) => {
      const id = ++nextTimer;
      timers.set(id, { at: now + delay, fn });
      return id;
    },
    clearTimeout: (id) => {
      timers.delete(id as number);
    },
  };
  const due: SyncDue[] = [];
  const runs: SyncTrigger[] = [];
  const pending: Array<(result: SyncRunResult) => void> = [];
  const rejects: Array<(error: unknown) => void> = [];
  const settled: Array<{ key: string; result: SyncRunResult; next: number }> = [];
  const faults = { due: 0, settle: 0 };
  /** Accounts whose Gmail reads compose holds (D10). */
  const held = new Set<string>();
  const busy = (): Error =>
    Object.assign(new Error('SQLITE_BUSY: database is locked at /private/brief.db'), { code: 'SQLITE_BUSY' });
  const port: SyncSchedulerPort = {
    due: () => {
      if (faults.due > 0) {
        faults.due--;
        throw busy();
      }
      return due;
    },
    attempt,
    held: (key) => held.has(key.accountId),
    run: (item) => {
      runs.push(item);
      return new Promise((resolve, reject) => {
        pending.push(resolve);
        rejects.push(reject);
      });
    },
    settle: (item, result, next) => {
      if (faults.settle > 0) {
        faults.settle--;
        throw busy();
      }
      settled.push({ key: item.executionKey, result, next });
      const row = due.find((candidate) => candidate.executionKey === item.executionKey);
      if (row) {
        row.nextEligibleAt = next;
        row.failureCount =
          result.state === 'failed' ? row.failureCount + 1 : result.state === 'deferred' ? row.failureCount : 0;
      }
    },
  };
  const scheduler = new SourceSyncScheduler(clock, port);
  const key = (name: string, lane: SyncLane = 'local', at = now): SyncDue => ({
    accountId: name,
    executionKey: name,
    lane,
    generation: 1,
    nextEligibleAt: at,
    failureCount: 0,
    cadenceMs: 60_000,
    blockedReason: null,
  });
  return {
    held,
    due,
    runs,
    settled,
    pending,
    rejects,
    scheduler,
    key,
    faults,
    advance: (ms: number) => {
      now += ms;
      for (let i = 0; i < 100; i++) {
        const ready = [...timers].filter(([, timer]) => timer.at <= now).sort((a, b) => a[1].at - b[1].at)[0];
        if (!ready) break;
        timers.delete(ready[0]);
        ready[1].fn();
      }
    },
    setNow: (value: number) => {
      now = value;
    },
    now: () => now,
    timers,
  };
}

// Value: protects=Google apps import side by side, per app and account (show-import-progress D6); fails_when=the google lane is one queue again, or local stops serializing; why_new=google was one shared queue; seam=none
describe('Google queues are one per app and account (show-import-progress D6)', () => {
  it('one Google account runs its four apps concurrently', () => {
    const h = harness();
    h.due.push(
      h.key('gmail-a', 'google'),
      h.key('calendar-a', 'google'),
      h.key('contacts-a', 'google'),
      h.key('drive-a', 'google'),
    );
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['gmail-a', 'calendar-a', 'contacts-a', 'drive-a']);
    h.scheduler.stop();
  });

  it('two Google accounts run Gmail concurrently', () => {
    const h = harness();
    h.due.push(h.key('gmail-a', 'google'), h.key('gmail-b', 'google'));
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['gmail-a', 'gmail-b']);
    h.scheduler.stop();
  });

  it('compose hold on account A yields A Gmail while A Calendar and B Gmail run', () => {
    const h = harness();
    h.held.add('gmail-a');
    h.due.push(h.key('gmail-a', 'google'), h.key('calendar-a', 'google'), h.key('gmail-b', 'google'));
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['calendar-a', 'gmail-b']);
    expect(h.scheduler.stateFor('gmail-a')).toBe('queued');
    h.scheduler.stop();
  });

  it('Apple local stays one queue', () => {
    const h = harness();
    h.due.push(h.key('mail', 'local'), h.key('notes', 'local'));
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['mail']);
    h.scheduler.stop();
  });
});

// Value: protects=Settings names the Apple app another one waits behind on the shared local queue (show-import-progress D3); fails_when=waitingBehind misses the holder, or names the waiting app itself; why_new=new method; seam=none
describe('waitingBehind (show-import-progress D3)', () => {
  it('waitingBehind names the Apple app holding local', () => {
    const h = harness();
    h.due.push(h.key('apple-mail:store', 'local'), h.key('apple-notes:store', 'local'));
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['apple-mail:store']);
    expect(h.scheduler.waitingBehind('apple-notes:store')).toBe('apple-mail');
    expect(h.scheduler.waitingBehind('apple-mail:store')).toBeNull();
    h.scheduler.stop();
  });

  it('waitingBehind is null when the same source holds the queue', () => {
    const h = harness();
    h.due.push(h.key('apple-calendar:a', 'local'), h.key('apple-calendar:b', 'local'));
    h.scheduler.start();
    expect(h.scheduler.waitingBehind('apple-calendar:b')).toBeNull();
    h.scheduler.stop();
  });
});

describe('source sync scheduler', () => {
  describe('compose holds a Gmail account (D10)', () => {
    it('a held Gmail yields only its own queue', async () => {
      const h = harness();
      h.held.add('gmail-a');
      h.due.push(h.key('gmail-a', 'google'), h.key('gmail-b', 'google'), h.key('calendar-a', 'google'));
      h.scheduler.start();
      expect(h.runs.map((r) => r.executionKey)).toEqual(['gmail-b', 'calendar-a']);
      h.pending[0]?.({ state: 'completed' });
      h.pending[1]?.({ state: 'completed' });
      await Promise.resolve();
      expect(h.runs).toHaveLength(2);
      // The held account waits queued, and its waiting plans no busy timer.
      expect(h.scheduler.stateFor('gmail-a')).toBe('queued');
      expect([...h.timers.values()].every((t) => t.at - h.now() >= 1_000)).toBe(true);
      h.scheduler.stop();
    });

    it('a held run that yields ends without failure, and the account runs again as soon as the hold lifts', async () => {
      const h = harness();
      h.due.push(h.key('gmail-a', 'google'), h.key('calendar-b', 'google'));
      h.scheduler.start();
      // Each Google app and account is its own queue: Calendar never waited on Gmail.
      expect(h.runs.map((r) => r.executionKey)).toEqual(['gmail-a', 'calendar-b']);
      // Compose holds A mid-run: the driver ends the run as yielded (no failure).
      h.held.add('gmail-a');
      h.pending[0]?.({ state: 'yielded' });
      await Promise.resolve();
      expect(h.runs.map((r) => r.executionKey)).toEqual(['gmail-a', 'calendar-b']);
      expect(h.settled[0]).toMatchObject({ key: 'gmail-a', result: { state: 'yielded' } });
      expect(h.due[0]?.failureCount).toBe(0);
      h.pending[1]?.({ state: 'completed' });
      await Promise.resolve();
      // Ticks while held start nothing for A (B's next check is a minute out).
      h.advance(30_000);
      expect(h.runs).toHaveLength(2);
      // The hold lifts (main's registry announces it and wakes the scheduler).
      h.held.delete('gmail-a');
      h.scheduler.wake();
      expect(h.runs.map((r) => r.executionKey)).toEqual(['gmail-a', 'calendar-b', 'gmail-a']);
      h.scheduler.stop();
    });

    it('a manual request for a held account (the check a send asks for) waits for the lift', () => {
      const h = harness();
      h.held.add('gmail-a');
      h.due.push(h.key('gmail-a', 'google', h.now() + 60_000));
      h.scheduler.start();
      h.scheduler.request({ ...h.key('gmail-a', 'google'), priority: 'manual' });
      expect(h.runs).toHaveLength(0);
      h.held.delete('gmail-a');
      h.scheduler.wake();
      expect(h.runs.map((r) => [r.executionKey, r.priority])).toEqual([['gmail-a', 'manual']]);
      h.scheduler.stop();
    });
  });

  // Value: protects=two Slack workspaces' scheduled checks run side by side while one workspace never runs two, and other lanes keep one slot; fails_when=the scheduler shares one slot for every Slack workspace again; why_new=Slack lanes became one queue per workspace; seam=none
  it("runs each Slack workspace's check on its own queue, one at a time per workspace", async () => {
    const h = harness();
    const slack = (account: string): SyncDue => ({ ...h.key(`slack:${account}`, 'slack'), accountId: account });
    h.due.push(slack('a'), slack('b'), h.key('wa1', 'whatsapp'), h.key('wa2', 'whatsapp'));
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['slack:a', 'slack:b', 'wa1']);
    expect(h.scheduler.stateFor('a')).toBe('checking');
    expect(h.scheduler.stateFor('b')).toBe('checking');
    h.scheduler.request({ ...slack('a'), priority: 'manual' });
    expect(h.runs).toHaveLength(3);
    h.pending[0]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['slack:a', 'slack:b', 'wa1', 'slack:a']);
    h.scheduler.stop();
  });

  it('coalesces timer storms and shares one slot per lane while distinct lanes progress', async () => {
    const h = harness();
    h.due.push(h.key('mail'), h.key('notes'), h.key('gmail', 'google'));
    h.scheduler.start();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['mail', 'gmail']);
    for (let i = 0; i < 20; i++) h.scheduler.wake();
    expect(h.runs).toHaveLength(2);
    h.pending[0]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs.map((r) => r.executionKey)).toEqual(['mail', 'gmail', 'notes']);
    h.scheduler.stop();
  });

  it('a deferred run is planned at its notBefore time and neither counts nor clears failures (Slack, D119)', async () => {
    const h = harness();
    h.due.push(h.key('slack'));
    h.scheduler.start();
    h.pending[0]?.({ state: 'failed' });
    await Promise.resolve();
    expect(h.due[0]?.failureCount).toBe(1);
    h.advance(60_000);
    expect(h.runs).toHaveLength(2);
    const until = h.now() + 15 * 60_000;
    h.pending[1]?.({ state: 'deferred', notBefore: until });
    await Promise.resolve();
    expect(h.settled[1]).toMatchObject({ result: { state: 'deferred' }, next: until });
    // Nothing runs during the pause; the check comes back once it ends.
    h.advance(14 * 60_000);
    expect(h.runs).toHaveLength(2);
    h.advance(60_000);
    expect(h.runs).toHaveLength(3);
    // The failure before the pause still counts: the next failure backs off from 2, not 1.
    h.pending[2]?.({ state: 'failed' });
    await Promise.resolve();
    expect(h.settled[2]?.next).toBe(h.now() + retryDelayMs(2, 0.5));
    // A notBefore already past never plans a check in the past.
    h.advance(retryDelayMs(2, 0.5));
    h.pending[3]?.({ state: 'deferred', notBefore: 0 });
    await Promise.resolve();
    expect(h.settled[3]?.next).toBe(h.now());
    h.scheduler.stop();
  });

  it('catches up once after an overdue wake, honors blocked accounts, and tolerates rollback', async () => {
    const h = harness();
    h.due.push(h.key('blocked'), h.key('later', 'google', 2_000));
    h.due[0]!.blockedReason = 'permission-required';
    h.scheduler.start();
    h.advance(2_000);
    expect(h.runs.map((r) => r.executionKey)).toEqual(['later']);
    h.setNow(10);
    h.scheduler.wake();
    h.pending[0]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs).toHaveLength(1);
    expect(h.settled[0]?.next).toBe(63_000);
    h.scheduler.stop();
  });

  it('ages automatic work behind manual requests and persists bounded retry delay', async () => {
    const h = harness();
    h.due.push(h.key('occupied', 'google', 1_000), h.key('automatic', 'google', 1_000));
    h.scheduler.start();
    h.scheduler.request({ ...h.key('manual', 'google'), priority: 'manual' });
    h.advance(60_000);
    h.pending[0]?.({ state: 'failed', retryAfterMs: 100_000 });
    await Promise.resolve();
    expect(h.settled[0]?.next).toBe(h.now() + 100_000);
    expect(h.runs[1]?.executionKey).toBe('automatic');
    h.pending[1]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs[2]?.executionKey).toBe('manual');
    h.scheduler.stop();
  });

  it('continues exponential backoff from persisted failure count after restart', async () => {
    const h = harness();
    const due = h.key('gmail', 'google');
    due.failureCount = 3;
    h.due.push(due);
    h.scheduler.start();
    h.pending[0]?.({ state: 'failed' });
    await Promise.resolve();
    expect(h.settled[0]?.next).toBe(1_000 + 240_000);
    h.scheduler.stop();
  });
  it('removes a disconnected store queue while preserving active work', async () => {
    const h = harness();
    h.due.push(h.key('apple-mail-store:a'), h.key('apple-notes-store:b'));
    h.scheduler.start();
    expect(h.runs).toHaveLength(1);
    h.scheduler.removePrefix('apple-notes-store:');
    h.due.splice(1, 1);
    h.pending[0]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs).toHaveLength(1);
    h.scheduler.stop();
  });
  it('runs one catch-up after sleep, and dispatches nothing after quit or disable', async () => {
    const h = harness();
    h.due.push(h.key('gmail', 'google', 2_000));
    h.scheduler.start();
    h.scheduler.stop();
    h.advance(120_000);
    expect(h.runs).toHaveLength(0);
    h.scheduler.start();
    expect(h.runs).toHaveLength(1);
    for (let i = 0; i < 10; i++) h.scheduler.wake();
    expect(h.runs).toHaveLength(1);
    h.due.splice(0, 1); // Disconnect disables the account before cancellation settles.
    h.scheduler.remove('gmail');
    h.pending[0]?.({ state: 'yielded' });
    await Promise.resolve();
    h.scheduler.stop();
    h.advance(120_000);
    expect(h.runs).toHaveLength(1);
  });

  it('a fenced attempt never runs and never occupies the lane its sibling needs', () => {
    const h = harness((key) => key.executionKey !== 'a-stale');
    h.due.push(h.key('a-stale'), h.key('b-fresh'));
    h.scheduler.start();
    h.advance(1);
    expect(h.runs.map((r) => r.executionKey)).toEqual(['b-fresh']);
    expect(h.scheduler.stateFor('a-stale')).not.toBe('checking');
    h.scheduler.stop();
  });

  it('tries the next candidate in the same drain when the lane head is stale', () => {
    const h = harness((key) => key.executionKey !== 'a-stale');
    h.due.push(h.key('a-stale'), h.key('b-fresh'), h.key('c-google', 'google'));
    h.scheduler.start();
    // No timer turn: the stale head must not cost its lane the drain.
    expect(h.runs.map((r) => r.executionKey)).toEqual(['b-fresh', 'c-google']);
    h.scheduler.stop();
  });

  it('restarts backoff from the stored count after a Reimport reset it outside the scheduler', async () => {
    const h = harness();
    const due = h.key('gmail', 'google');
    due.failureCount = 3;
    h.due.push(due);
    h.scheduler.start();
    h.pending[0]?.({ state: 'failed' });
    await Promise.resolve();
    expect(h.settled[0]?.next).toBe(1_000 + 240_000);
    due.failureCount = 0; // A manual Reimport completed and reset the durable count.
    h.advance(240_000);
    expect(h.runs).toHaveLength(2);
    h.pending[1]?.({ state: 'failed' });
    await Promise.resolve();
    expect(h.settled[1]?.next).toBe(h.now() + 30_000);
    h.scheduler.stop();
  });

  it('settles a rejected run as a failure with the first backoff step', async () => {
    const h = harness();
    h.due.push(h.key('gmail', 'google'));
    h.scheduler.start();
    h.rejects[0]?.(new Error('worker crashed'));
    await Promise.resolve();
    await Promise.resolve();
    expect(h.settled[0]).toMatchObject({ key: 'gmail', result: { state: 'failed' }, next: 1_000 + 30_000 });
    h.scheduler.stop();
  });

  it('caps exponential backoff at thirty minutes', async () => {
    const h = harness();
    const due = h.key('gmail', 'google');
    due.failureCount = 40;
    h.due.push(due);
    h.scheduler.start();
    h.pending[0]?.({ state: 'failed' });
    await Promise.resolve();
    expect(h.settled[0]?.next).toBe(1_000 + 30 * 60_000);
    h.scheduler.stop();
  });

  it('re-dispatches a yielded slice on the next turn instead of waiting a cadence', async () => {
    const h = harness();
    h.due.push(h.key('notes'));
    h.scheduler.start();
    h.pending[0]?.({ state: 'yielded' });
    await Promise.resolve();
    expect(h.settled[0]?.next).toBe(1_000);
    h.advance(1);
    expect(h.runs).toHaveLength(2);
    h.scheduler.stop();
  });

  it('keeps a manual reimport requested mid-run but drops an automatic tick the run satisfied', async () => {
    const h = harness();
    h.due.push(h.key('gmail', 'google', 50_000));
    h.scheduler.start();
    h.scheduler.request({ ...h.key('gmail', 'google'), priority: 'automatic' });
    expect(h.runs).toHaveLength(1);
    h.scheduler.request({ ...h.key('gmail', 'google'), priority: 'automatic' });
    h.pending[0]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs).toHaveLength(1);
    h.scheduler.request({ ...h.key('gmail', 'google'), priority: 'automatic' });
    expect(h.runs).toHaveLength(2);
    h.scheduler.request({ ...h.key('gmail', 'google'), priority: 'manual' });
    h.pending[1]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.runs.map((r) => r.priority)).toEqual(['automatic', 'automatic', 'manual']);
    h.scheduler.stop();
  });

  it('re-arms and later dispatches when reading the due set throws once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const h = harness();
      h.due.push(h.key('mail'));
      h.faults.due = 1;
      h.scheduler.start();
      expect(h.runs).toHaveLength(0);
      expect(h.timers.size).toBe(1);
      expect(warn).toHaveBeenCalledWith(
        '[source-sync] tick failed',
        expect.stringMatching(/^source-check-failed \(Error at [\w./-]+:\d+:\d+\)$/),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain('/private/brief.db');
      h.advance(1);
      expect(h.runs.map((r) => r.executionKey)).toEqual(['mail']);
      h.scheduler.stop();
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps draining and re-arms when a settle write throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const h = harness();
      h.due.push(h.key('mail'), h.key('notes'));
      h.scheduler.start();
      h.faults.settle = 1;
      h.pending[0]?.({ state: 'completed' });
      await Promise.resolve();
      expect(h.runs.map((r) => r.executionKey)).toEqual(['mail', 'notes']);
      expect(warn).toHaveBeenCalledWith(
        '[source-sync] settle failed',
        expect.stringMatching(/^source-check-failed \(Error at [\w./-]+:\d+:\d+\)$/),
      );
      h.pending[1]?.({ state: 'completed' });
      await Promise.resolve();
      expect(h.timers.size).toBe(1);
      h.scheduler.stop();
    } finally {
      warn.mockRestore();
    }
  });

  it('persists a run that settles after stop without draining or arming a timer', async () => {
    const h = harness();
    h.due.push(h.key('mail'), h.key('notes'));
    h.scheduler.start();
    h.scheduler.stop();
    expect(h.timers.size).toBe(0);
    h.pending[0]?.({ state: 'completed' });
    await Promise.resolve();
    expect(h.settled.map((s) => s.key)).toEqual(['mail']);
    expect(h.runs).toHaveLength(1);
    expect(h.timers.size).toBe(0);
  });

  it('grows the retry delay from 30 s to a 30 min cap with bounded jitter', () => {
    expect([1, 2, 3, 6, 7, 20].map((n) => retryDelayMs(n, 0.5))).toEqual([
      30_000, 60_000, 120_000, 960_000, 1_800_000, 1_800_000,
    ]);
    expect(retryDelayMs(1, 0)).toBe(27_000);
    expect(retryDelayMs(1, 1)).toBe(33_000);
  });

  it('reports checking for an active account, queued for a waiting one, and ignores requests after stop', () => {
    const h = harness();
    h.due.push(h.key('mail'), h.key('notes'));
    h.scheduler.start();
    expect(h.scheduler.stateFor('mail')).toBe('checking');
    expect(h.scheduler.stateFor('notes')).toBe('queued');
    expect(h.scheduler.stateFor('other')).toBeNull();
    h.scheduler.stop();
    expect(h.scheduler.stateFor('notes')).toBeNull();
    h.scheduler.request({ ...h.key('late'), priority: 'manual' });
    expect(h.scheduler.stateFor('late')).toBeNull();
    expect(h.runs).toHaveLength(1);
  });
});

// Value: protects=a send imports its one conversation at once, coalesced and inside the account's run ownership
// (messaging-polish D6); fails_when=scoped requests queue one run each, a scoped request hides the whole-account
// check, or a scoped run starts beside the account's active run; why_new=SyncTrigger.scope; seam=SourceSyncScheduler.request
describe('conversation-scoped requests (messaging-polish D6)', () => {
  const scoped = (h: ReturnType<typeof harness>, name: string, ...conversations: string[]): SyncTrigger => ({
    ...h.key(name),
    priority: 'manual',
    scope: { conversations },
  });
  const completeFirst = async (h: ReturnType<typeof harness>): Promise<void> => {
    h.pending.shift()!({ state: 'completed' });
    await Promise.resolve();
  };

  it('three scoped requests for one chat leave one pending entry', async () => {
    const h = harness();
    h.due.push(h.key('other'));
    h.scheduler.start();
    expect(h.runs.map((run) => run.executionKey)).toEqual(['other']);
    h.scheduler.request(scoped(h, 'wa', 'chat-1'));
    h.scheduler.request(scoped(h, 'wa', 'chat-1'));
    h.scheduler.request(scoped(h, 'wa', 'chat-2'));
    await completeFirst(h);
    expect(h.runs.map((run) => run.executionKey)).toEqual(['other', 'wa']);
    expect(h.runs[1]?.priority).toBe('manual');
    expect(h.runs[1]?.scope?.conversations).toEqual(['chat-1', 'chat-2']);
    await completeFirst(h);
    expect(h.runs).toHaveLength(2);
  });

  it('scoped and unscoped requests merge to unscoped', async () => {
    const h = harness();
    h.due.push(h.key('other'));
    h.scheduler.start();
    h.scheduler.request(scoped(h, 'wa', 'chat-1'));
    h.scheduler.request({ ...h.key('wa'), priority: 'automatic' });
    h.scheduler.request(scoped(h, 'wa', 'chat-2'));
    await completeFirst(h);
    expect(h.runs.map((run) => run.executionKey)).toEqual(['other', 'wa']);
    expect(h.runs[1]?.scope).toBeUndefined();
    expect(h.runs[1]?.priority).toBe('manual');
  });

  it("a scoped request never runs beside the account's active run", async () => {
    const h = harness();
    h.due.push(h.key('wa', 'whatsapp'));
    h.scheduler.start();
    expect(h.runs).toHaveLength(1);
    h.scheduler.request({ ...scoped(h, 'wa', 'chat-1'), lane: 'whatsapp' });
    expect(h.runs).toHaveLength(1);
    expect(h.scheduler.stateFor('wa')).toBe('checking');
    await completeFirst(h);
    expect(h.runs).toHaveLength(2);
    expect(h.runs[1]?.scope?.conversations).toEqual(['chat-1']);
  });

  it("a scoped run keeps the account's ordinary check pending and its planned time", async () => {
    const h = harness();
    h.due.push(h.key('other'), { ...h.key('wa'), nextEligibleAt: h.now() + 600_000 });
    h.scheduler.start();
    h.scheduler.request(scoped(h, 'wa', 'chat-1'));
    await completeFirst(h);
    expect(h.runs[1]?.scope?.conversations).toEqual(['chat-1']);
    // The ordinary check falls due while the scoped run is active.
    h.scheduler.request({ ...h.key('wa'), priority: 'automatic' });
    await completeFirst(h);
    expect(h.settled.at(-1)).toMatchObject({ key: 'wa', next: 1_000 + 600_000 });
    expect(h.runs).toHaveLength(3);
    expect(h.runs[2]?.scope).toBeUndefined();
  });

  it('a request of another generation replaces the pending scoped entry', async () => {
    const h = harness();
    h.due.push(h.key('other'));
    h.scheduler.start();
    h.scheduler.request(scoped(h, 'wa', 'chat-1'));
    h.scheduler.request({ ...scoped(h, 'wa', 'chat-2'), generation: 2 });
    await completeFirst(h);
    expect(h.runs[1]).toMatchObject({ generation: 2, scope: { conversations: ['chat-2'] } });
  });
});
