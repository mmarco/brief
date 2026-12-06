/**
 * The one timing rule for confirmation checks after a source accepts a send (confirm-sends-soon-after-send D1): each
 * sender checks its own proof at about 1, 3, 8, 20 and 60 seconds after the acceptance, and stops at the first check
 * that settles the send. The schedule holds no durable state: after a quit, each sender's launch recovery checks.
 */
export const SEND_CONFIRMATION_DELAYS_MS: readonly number[] = [1000, 3000, 8000, 20000, 60000];

export interface ConfirmationTimers {
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface SendConfirmationOptions {
  timers?: ConfirmationTimers;
  /** Delays from the acceptance, ascending. */
  delaysMs?: readonly number[];
  /** A check that throws does not end the schedule; this reports it. */
  onError?: (error: unknown) => void;
}

export interface SendConfirmationSchedule {
  cancel(): void;
}

const realTimers: ConfirmationTimers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Runs `check` on the schedule until it returns true (the send is settled: stop), the delays end, or `cancel`.
 * One check runs at a time; the next one waits for it.
 */
export function scheduleSendConfirmation(
  check: () => boolean | Promise<boolean>,
  options: SendConfirmationOptions = {},
): SendConfirmationSchedule {
  const timers = options.timers ?? realTimers;
  const delays = options.delaysMs ?? SEND_CONFIRMATION_DELAYS_MS;
  let cancelled = false;
  let handle: unknown = null;
  const arm = (index: number): void => {
    const at = delays[index];
    if (cancelled || at === undefined) return;
    handle = timers.setTimeout(
      () => {
        handle = null;
        void (async () => {
          let settled = false;
          try {
            settled = await check();
          } catch (error) {
            options.onError?.(error);
          }
          if (!settled) arm(index + 1);
        })();
      },
      at - (index === 0 ? 0 : (delays[index - 1] ?? 0)),
    );
  };
  arm(0);
  return {
    cancel: () => {
      cancelled = true;
      if (handle !== null) timers.clearTimeout(handle);
      handle = null;
    },
  };
}
