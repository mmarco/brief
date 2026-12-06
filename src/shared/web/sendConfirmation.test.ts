// Value: protects=one timing rule for every sender's confirmation checks (confirm-sends-soon-after-send D1); fails_when=a check runs after confirmation or cancel, the delays drift from 1, 3, 8, 20 and 60 s, or a failed check ends the schedule; why_new=new shared helper; seam=injected timers
import { describe, expect, it } from 'vitest';
import { SEND_CONFIRMATION_DELAYS_MS, scheduleSendConfirmation, type ConfirmationTimers } from './sendConfirmation';

function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; run: () => void }>();
  const timers: ConfirmationTimers = {
    setTimeout: (run, ms) => {
      const id = next++;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeout: (id) => void pending.delete(id as number),
  };
  /** Moves the clock and runs each due timer in order, letting each check settle. */
  const advanceTo = async (target: number): Promise<void> => {
    for (;;) {
      const due = [...pending.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      pending.delete(due[0]);
      now = due[1].at;
      due[1].run();
      for (let i = 0; i < 5; i++) await Promise.resolve();
    }
    now = target;
  };
  return { timers, advanceTo, pending: () => pending.size };
}

describe('scheduleSendConfirmation', () => {
  it('checks at 1, 3, 8, 20 and 60 seconds after acceptance, then stops', async () => {
    expect([...SEND_CONFIRMATION_DELAYS_MS]).toEqual([1000, 3000, 8000, 20000, 60000]);
    const t = fakeTimers();
    const at: number[] = [];
    let clock = 0;
    scheduleSendConfirmation(() => (at.push(clock), false), { timers: t.timers });
    for (const ms of [999, 1000, 3000, 8000, 20000, 60000, 600000]) {
      clock = ms;
      await t.advanceTo(ms);
    }
    expect(at).toEqual([1000, 3000, 8000, 20000, 60000]);
    expect(t.pending()).toBe(0);
  });

  it('stops at the first check that confirms', async () => {
    const t = fakeTimers();
    let calls = 0;
    scheduleSendConfirmation(async () => ++calls === 2, { timers: t.timers });
    await t.advanceTo(600000);
    expect(calls).toBe(2);
    expect(t.pending()).toBe(0);
  });

  it('makes no check after cancel', async () => {
    const t = fakeTimers();
    let calls = 0;
    const schedule = scheduleSendConfirmation(() => (calls++, false), { timers: t.timers });
    await t.advanceTo(1000);
    schedule.cancel();
    await t.advanceTo(600000);
    expect(calls).toBe(1);
    expect(t.pending()).toBe(0);
  });

  it('continues after a check that throws, and reports it', async () => {
    const t = fakeTimers();
    let calls = 0;
    const errors: unknown[] = [];
    scheduleSendConfirmation(
      () => {
        if (++calls === 1) throw new Error('offline');
        return false;
      },
      { timers: t.timers, onError: (error) => errors.push(error) },
    );
    await t.advanceTo(600000);
    expect(calls).toBe(5);
    expect(errors).toHaveLength(1);
  });
});
