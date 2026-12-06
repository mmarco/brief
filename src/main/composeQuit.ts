/**
 * Quitting with open Gmail composers (add-gmail-compose R76; spec gmail-compose: "Closing the composer, navigating away
 * or quitting SHALL first save unsaved changes once. If that save fails, Brief SHALL ask whether to keep editing or
 * leave without the unsaved changes.").
 *
 * before-quit asks first: it sends the window `onComposeQuit`, and the window's one compose guard closes every
 * composer (each close saves once) and answers `composeQuitAnswer`:
 *
 *   • 'closed': every composer closed; the quit goes on (compose.stop() and the rest of before-quit).
 *   • 'unsaved': a save failed; the quit is cancelled and the guard shows the leave prompt. Keep editing stays.
 *   • 'leave': Leave anyway on that prompt; Brief quits again, and this time does not ask.
 *
 * A composer with a pending Send (Undo, sending or accepted) is not closed: it stays open with its quitting note while
 * compose.stop() drains that Send (REV-32, D4).
 *
 * No window to ask, or no answer within COMPOSE_QUIT_WAIT_MS, and the quit goes on as if there were no composer:
 * compose.stop() still drains a pending Send and gives saves in flight their few seconds.
 */

/** How long before-quit waits for the window to close its composers. */
export const COMPOSE_QUIT_WAIT_MS = 5_000;

export type ComposeQuitAnswer = 'closed' | 'unsaved' | 'leave';

export interface ComposeQuitDeps {
  /** Sends the window `onComposeQuit`; false when there is no window to ask. */
  ask: () => boolean;
  /** Starts the quit again (`app.quit()`), after Leave anyway. */
  quit: () => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
}

export interface ComposeQuitGate {
  /**
   * before-quit's first step: `proceed` (the rest of the quit) runs once the window answers that its composers
   * closed, at once without a window or after Leave anyway, or after COMPOSE_QUIT_WAIT_MS without an answer; never
   * after 'unsaved'. A before-quit while the window is being asked waits for the same answer.
   */
  beforeQuit(proceed: () => void): void;
  /** The window's answer (composeQuitAnswer). */
  answer(answer: ComposeQuitAnswer): void;
}

export function createComposeQuitGate(deps: ComposeQuitDeps): ComposeQuitGate {
  /** The quit waiting on the window's answer: true goes on, false cancels it. */
  let waiting: ((goOn: boolean) => void) | null = null;
  /** Leave anyway was chosen: the quit it starts asks nothing. */
  let leaving = false;

  return {
    beforeQuit(proceed) {
      if (waiting) return;
      if (leaving) {
        proceed();
        return;
      }
      let handle: unknown;
      const settle = (goOn: boolean): void => {
        if (waiting !== settle) return;
        waiting = null;
        deps.clearTimer(handle);
        if (goOn) proceed();
      };
      // Set before asking: an answer may arrive before ask() returns.
      waiting = settle;
      let asked = false;
      try {
        asked = deps.ask();
      } catch {
        // Asking the window threw (it went away mid-send): as with no window, the quit goes on.
        asked = false;
      } finally {
        // The gate never stays waiting on a window it did not ask.
        if (!asked) settle(true);
      }
      if (!asked) return;
      if (waiting === settle) handle = deps.setTimer(() => settle(true), COMPOSE_QUIT_WAIT_MS);
    },
    answer(answer) {
      if (answer === 'leave') {
        leaving = true;
        // A quit still waiting goes on; otherwise (it was cancelled for the prompt) Brief quits again.
        if (waiting) waiting(true);
        else deps.quit();
        return;
      }
      waiting?.(answer === 'closed');
    },
  };
}
