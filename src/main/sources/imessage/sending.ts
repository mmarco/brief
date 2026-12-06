import type { ImessageExecutionContext } from '../../workers/imessageSendWorker';
import {
  SEND_CONFIRMATION_DELAYS_MS,
  scheduleSendConfirmation,
  type ConfirmationTimers,
  type SendConfirmationSchedule,
} from '../../../shared/web/sendConfirmation';
import { describeSyncError } from '../../sourceSyncErrors';

export interface ImessageSendingDeps {
  accounts(): string[];
  context(accountId: string): Promise<ImessageExecutionContext>;
  repair(highWater: number): Promise<void>;
  recover(
    context: ImessageExecutionContext,
    input: { cutoff: number; highWater: number; batchLimit: 50; checksPerAccount: 4 },
  ): Promise<{ pages: number; checks: number }>;
  quiesce(accountId: string): Promise<void>;
  now?: () => number;
  /** The confirmation schedule's timers; real timers by default. */
  confirmationTimers?: ConfirmationTimers;
}

/** Source lifecycle owns launch recovery, never a reusable send authorization. */
export function createImessageSending(deps: ImessageSendingDeps) {
  let recovery: Promise<void> | undefined;
  let stopped = false;
  /** Set only at stop (quit): an account quiesce leaves later sends of other accounts confirmable. */
  let closed = false;
  const schedules = new Map<string, Set<SendConfirmationSchedule>>();
  const cancel = (accountId: string): void => {
    for (const schedule of schedules.get(accountId) ?? []) schedule.cancel();
    schedules.delete(accountId);
  };
  return {
    recover(): Promise<void> {
      if (recovery) return recovery;
      const highWater = (deps.now ?? Date.now)();
      const accounts = deps.accounts();
      recovery = (async () => {
        await deps.repair(highWater);
        for (const accountId of accounts) {
          if (stopped) return;
          try {
            const context = await deps.context(accountId);
            if (stopped) return;
            await deps.recover(context, { cutoff: 0, highWater, batchLimit: 50, checksPerAccount: 4 });
          } catch {
            // Retained, inaccessible or replaced stores keep their durable outcomes.
          }
        }
      })();
      return recovery;
    },
    /**
     * Runs `check` (the exact native identity check of a send accepted in this run) on the shared confirmation
     * schedule until it returns true. These checks belong to the send, not to launch recovery, so they use none of
     * recovery's per-account limit (confirm-sends-soon-after-send D4). Nothing is stored: after a quit, recovery checks.
     */
    confirmAccepted(accountId: string, check: () => Promise<boolean>): void {
      if (closed) return;
      const own = schedules.get(accountId) ?? new Set<SendConfirmationSchedule>();
      schedules.set(accountId, own);
      let runs = 0;
      const schedule = scheduleSendConfirmation(
        async () => {
          runs += 1;
          // The last check ends the schedule whatever it finds, a throw included.
          if (runs >= SEND_CONFIRMATION_DELAYS_MS.length) own.delete(schedule);
          const settled = await check();
          if (settled) own.delete(schedule);
          return settled;
        },
        {
          ...(deps.confirmationTimers ? { timers: deps.confirmationTimers } : {}),
          onError: (error) => console.warn(`[imessage] send confirmation check failed: ${describeSyncError(error)}`),
        },
      );
      own.add(schedule);
    },
    async quiesce(accountId?: string): Promise<void> {
      stopped = true;
      if (accountId) cancel(accountId);
      else {
        closed = true;
        for (const id of [...schedules.keys()]) cancel(id);
      }
      await Promise.all((accountId ? [accountId] : deps.accounts()).map((id) => deps.quiesce(id)));
    },
  };
}
