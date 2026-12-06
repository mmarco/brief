import { describe, expect, it, vi } from 'vitest';
import { createImessageSending } from './sending';
import type { ImessageExecutionContext } from '../../workers/imessageSendWorker';

const context: ImessageExecutionContext = {
  region: 'US',
  accountId: 'a',
  accountGeneration: 1,
  storeIdentity: 'fixture:imsg-stub',
  fixture: true,
  chatDbPath: '/owned/db',
  binaryPath: '/owned/stub',
  draftFileRoot: '/owned/files',
};
describe('Messages source sending lifecycle', () => {
  it('repairs launch authority before checking only captured accounts once', async () => {
    const order: string[] = [];
    const accounts = ['a'];
    const recover = vi.fn(async (_context, input) => {
      order.push('check');
      expect(input).toEqual({ cutoff: 0, highWater: 10, batchLimit: 50, checksPerAccount: 4 });
      return { pages: 1, checks: 0 };
    });
    const owner = createImessageSending({
      accounts: () => [...accounts],
      context: async () => context,
      recover,
      quiesce: vi.fn(),
      repair: async () => {
        order.push('repair');
        accounts.push('new');
      },
      now: () => 10,
    });
    await owner.recover();
    await owner.recover();
    expect(order).toEqual(['repair', 'check']);
    expect(recover).toHaveBeenCalledOnce();
  });
  it('repairs offline work without contacting a helper and awaits quiescence', async () => {
    const recover = vi.fn();
    const repair = vi.fn();
    let release!: () => void;
    const quiesce = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const owner = createImessageSending({
      accounts: () => ['a'],
      context: async () => {
        throw new Error('offline');
      },
      recover,
      repair,
      quiesce,
      now: () => 10,
    });
    await owner.recover();
    expect(repair).toHaveBeenCalledWith(10);
    expect(recover).not.toHaveBeenCalled();
    let settled = false;
    const stopping = owner.quiesce('a').then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    await stopping;
    expect(settled).toBe(true);
  });
});

/** Timers the test fires by hand; `delays` records each armed delay in order. */
function manualTimers() {
  const pending: Array<{ id: number; run: () => void }> = [];
  const delays: number[] = [];
  let next = 0;
  return {
    pending,
    delays,
    timers: {
      setTimeout: (run: () => void, ms: number) => {
        next += 1;
        pending.push({ id: next, run });
        delays.push(ms);
        return next;
      },
      clearTimeout: (handle: unknown) => {
        const index = pending.findIndex((timer) => timer.id === handle);
        if (index >= 0) pending.splice(index, 1);
      },
    },
    /** Fires every armed timer once and lets the checks they start settle. */
    async fireAll(): Promise<void> {
      for (const timer of pending.splice(0)) timer.run();
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
  };
}

describe('Messages source confirmation after a send (confirm-sends-soon-after-send)', () => {
  function owner(timers: ReturnType<typeof manualTimers>['timers'], recover = vi.fn()) {
    return createImessageSending({
      accounts: () => ['a', 'b'],
      context: async () => context,
      recover,
      repair: vi.fn(),
      quiesce: vi.fn(async () => undefined),
      now: () => 10,
      confirmationTimers: timers,
    });
  }

  it('runs the check of a send accepted in this run on the shared schedule until it settles', async () => {
    // Value: protects=an accepted send is checked at 1, 3, 8, 20 and 60 s without a user action and stops once settled;
    // fails_when=no check runs until the user presses Check, or checks continue after the parts are in history;
    // why_new=confirm-sends-soon-after-send 3.1; seam=createImessageSending.confirmAccepted + injected timers
    const clock = manualTimers();
    const recover = vi.fn();
    const sending = owner(clock.timers, recover);
    const answers = [false, false, true];
    const check = vi.fn(async () => answers.shift() ?? false);
    sending.confirmAccepted('a', check);
    for (let round = 0; round < 5; round += 1) await clock.fireAll();
    expect(check).toHaveBeenCalledTimes(3);
    expect(clock.delays).toEqual([1000, 2000, 5000]);
    expect(clock.pending).toHaveLength(0);
    // D4: the send's own checks are not launch recovery and use none of its limit.
    expect(recover).not.toHaveBeenCalled();
  });

  it('ends after the last delay when a part never reaches history', async () => {
    // Value: protects=a part without a native identity is not checked forever; fails_when=the schedule re-arms after
    // the 60 s check or never ends; why_new=confirm-sends-soon-after-send 3.1; seam=confirmAccepted + injected timers
    const clock = manualTimers();
    const sending = owner(clock.timers);
    const check = vi.fn(async () => false);
    sending.confirmAccepted('a', check);
    for (let round = 0; round < 8; round += 1) await clock.fireAll();
    expect(check).toHaveBeenCalledTimes(5);
    expect(clock.delays).toEqual([1000, 2000, 5000, 12000, 40000]);
    expect(clock.pending).toHaveLength(0);
  });

  it('stops the checks of a quiesced account and of every account at stop', async () => {
    // Value: protects=no scheduled check runs after the account is disabled/disconnected or after quit; fails_when=a
    // timer armed before the quiesce still reads Messages history; why_new=confirm-sends-soon-after-send 3.1;
    // seam=createImessageSending.quiesce(accountId) / quiesce()
    const clock = manualTimers();
    const sending = owner(clock.timers);
    const checkA = vi.fn(async () => false);
    const checkB = vi.fn(async () => false);
    sending.confirmAccepted('a', checkA);
    sending.confirmAccepted('b', checkB);
    await sending.quiesce('a');
    await clock.fireAll();
    expect(checkA).not.toHaveBeenCalled();
    expect(checkB).toHaveBeenCalledOnce();
    await sending.quiesce();
    await clock.fireAll();
    sending.confirmAccepted('b', checkB);
    await clock.fireAll();
    expect(checkB).toHaveBeenCalledOnce();
    expect(clock.pending).toHaveLength(0);
  });

  it('keeps the schedule after a failing check and logs only the described error', async () => {
    // Value: protects=one failing read does not end confirmation and its log carries no message text;
    // fails_when=the schedule ends at the first error, or the log line contains the error's own message;
    // why_new=confirm-sends-soon-after-send 3.1; seam=confirmAccepted onError → describeSyncError
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const clock = manualTimers();
      const sending = owner(clock.timers);
      let calls = 0;
      const check = vi.fn(async () => {
        calls += 1;
        if (calls === 1) throw new Error('Private message text');
        return true;
      });
      sending.confirmAccepted('a', check);
      await clock.fireAll();
      await clock.fireAll();
      expect(check).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledOnce();
      const line = String(warn.mock.calls[0]?.[0]);
      expect(line).toMatch(/^\[imessage\] send confirmation check failed: /);
      expect(line).not.toContain('Private message text');
    } finally {
      warn.mockRestore();
    }
  });
});
