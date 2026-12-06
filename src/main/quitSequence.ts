/**
 * Quit settlement: each step (wait for runs, dispose the workers, close the
 * database) runs in order and a throwing step is logged and skipped. The final
 * `quit` always runs, because `before-quit` keeps cancelling every later quit
 * until it has.
 */
export async function runQuitSequence(
  steps: ReadonlyArray<readonly [stage: string, step: () => unknown]>,
  quit: () => void,
  onError: (stage: string, error: unknown) => void,
): Promise<void> {
  try {
    for (const [stage, step] of steps) {
      try {
        await step();
      } catch (error) {
        onError(stage, error);
      }
    }
  } finally {
    quit();
  }
}

export type QuitStep = readonly [stage: string, step: () => unknown];

/** How long quit waits for any one step (runs to settle, workers to exit) before moving on. */
export const QUIT_STEP_BOUND_MS = 10_000;

export interface QuitPlan {
  /**
   * Mail compose's stop, which first drains a pending Send (REV-32, D4): its Undo countdown, then its dispatch bounded
   * by QUIT_SEND_SETTLE_MS. It runs before settle under its own bound, `composeBoundMs`, which outlasts the step bound.
   */
  compose?: () => Promise<unknown>;
  composeBoundMs?: number;
  /** Every cancelled source run, scheduled check and module stop. */
  settle(): Promise<unknown>;
  /**
   * Every utilityProcess's disposal (the backfill and the retrieval worker),
   * each resolving once its child has exited. Both hold the database open, so
   * the database closes only after all of them, or after the bound.
   */
  dispose: ReadonlyArray<() => Promise<unknown> | undefined>;
  /** The launch location's last write (complete-uat-ws10-navigation-recovery D2): it uses the database close closes. */
  launchLocation?: () => Promise<unknown>;
  close(): void;
}

/**
 * The quit steps in their one order: compose stops (a pending Send drains), runs settle, then every worker exits, the
 * launch location's last write settles, then the database closes.
 */
export function quitSteps(plan: QuitPlan, boundMs = QUIT_STEP_BOUND_MS): QuitStep[] {
  const bounded = async (work: Promise<unknown>, ms = boundMs): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        work,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const compose = plan.compose;
  return [
    ...(compose ? [['compose', () => bounded(compose(), plan.composeBoundMs ?? boundMs)] as const] : []),
    ['settle', () => bounded(plan.settle())],
    [
      'dispose',
      async () => {
        // allSettled: one worker failing to stop must not let close run while another still holds the database.
        let failure: { reason: unknown } | undefined;
        await bounded(
          Promise.allSettled(plan.dispose.map((dispose) => Promise.resolve().then(dispose))).then((results) => {
            failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
          }),
        );
        if (failure) throw failure.reason;
      },
    ],
    ...(plan.launchLocation ? [['launch-location', () => bounded(plan.launchLocation!())] as const] : []),
    ['close', () => plan.close()],
  ];
}
