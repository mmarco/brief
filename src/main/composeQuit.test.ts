/**
 * Quitting with open composers (add-gmail-compose R76): before-quit asks the window's compose guard to close every
 * composer first, and the quit goes on, waits or is cancelled by its answer.
 */
import { describe, expect, it, vi } from 'vitest';
import { COMPOSE_QUIT_WAIT_MS, createComposeQuitGate } from './composeQuit';

function harness(windowAnswers = true) {
  const order: string[] = [];
  const timers = new Map<number, () => void>();
  let seq = 0;
  const ask = vi.fn(() => {
    order.push('ask');
    return windowAnswers;
  });
  const quit = vi.fn(() => order.push('quit again'));
  const gate = createComposeQuitGate({
    ask,
    quit,
    setTimer: (fn, ms) => {
      expect(ms).toBe(COMPOSE_QUIT_WAIT_MS);
      seq += 1;
      timers.set(seq, fn);
      return seq;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
  });
  /** The rest of before-quit: compose.stop(), then everything else and the final app.quit(). */
  const proceed = (): void => {
    order.push('compose.stop');
    order.push('quit');
  };
  const fire = (): void => {
    for (const [id, fn] of [...timers]) {
      timers.delete(id);
      fn();
    }
  };
  return { gate, order, ask, quit, proceed, fire, timers };
}

describe('compose quit gate (R76)', () => {
  // Value: protects=a quit saves every composer before compose.stop() runs; fails_when=stop() runs first (pending text
  // lost) or the quit never goes on; why_new=final fix wave B; seam=before-quit → onComposeQuit → composeQuitAnswer
  it("answer 'closed': stop() then the quit, once", () => {
    const h = harness();
    h.gate.beforeQuit(h.proceed);
    expect(h.order).toEqual(['ask']);
    // A second Cmd+Q while the window closes its composers asks nothing more.
    h.gate.beforeQuit(h.proceed);
    expect(h.ask).toHaveBeenCalledTimes(1);
    h.gate.answer('closed');
    expect(h.order).toEqual(['ask', 'compose.stop', 'quit']);
    expect(h.timers.size).toBe(0);
    // A late duplicate answer does nothing.
    h.gate.answer('closed');
    expect(h.order).toEqual(['ask', 'compose.stop', 'quit']);
  });

  // Value: protects=a failed save holds the quit for the leave prompt; fails_when=Brief quits and drops the unsaved
  // text without asking; why_new=final fix wave B; seam=composeQuitAnswer 'unsaved'
  it("answer 'unsaved': the quit is cancelled; Leave anyway quits again without asking", () => {
    const h = harness();
    h.gate.beforeQuit(h.proceed);
    h.gate.answer('unsaved');
    h.fire();
    expect(h.order).toEqual(['ask']);
    // Keep editing: nothing happens. A later quit asks again.
    h.gate.beforeQuit(h.proceed);
    expect(h.ask).toHaveBeenCalledTimes(2);
    h.gate.answer('unsaved');
    // Leave anyway: app.quit() again, whose before-quit goes straight on.
    h.gate.answer('leave');
    expect(h.quit).toHaveBeenCalledTimes(1);
    h.gate.beforeQuit(h.proceed);
    expect(h.ask).toHaveBeenCalledTimes(2);
    expect(h.order).toEqual(['ask', 'ask', 'quit again', 'compose.stop', 'quit']);
  });

  // Value: protects=a window that never answers cannot hold the quit; fails_when=a hung or absent renderer keeps Brief
  // from quitting; why_new=final fix wave B; seam=COMPOSE_QUIT_WAIT_MS timer
  it('no answer within 5 s: the quit goes on; a late answer then changes nothing', () => {
    const h = harness();
    h.gate.beforeQuit(h.proceed);
    h.fire();
    expect(h.order).toEqual(['ask', 'compose.stop', 'quit']);
    h.gate.answer('unsaved');
    expect(h.order).toEqual(['ask', 'compose.stop', 'quit']);
  });

  it('no window to ask: the quit goes on at once', () => {
    const h = harness(false);
    h.gate.beforeQuit(h.proceed);
    expect(h.order).toEqual(['ask', 'compose.stop', 'quit']);
    expect(h.timers.size).toBe(0);
  });

  // Value: protects=a failure to ask the window never wedges the quit; fails_when=a throw leaves the gate waiting, so
  // every later before-quit returns at once and Brief never quits; why_new=N1 follow-up (R81); seam=deps.ask
  it('ask() throwing: the quit goes on as without a window, and the gate is not left waiting', () => {
    const h = harness();
    h.ask.mockImplementationOnce(() => {
      throw new Error('window gone');
    });
    h.gate.beforeQuit(h.proceed);
    expect(h.order).toEqual(['compose.stop', 'quit']);
    expect(h.timers.size).toBe(0);
    h.gate.beforeQuit(h.proceed);
    expect(h.ask).toHaveBeenCalledTimes(2);
  });
});
