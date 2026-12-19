/** WhatsApp imports, boot resume and scheduled checks. */
import {
  enabledWhatsappAccounts,
  whatsappStoreFor,
  type WhatsappSourceAccount,
} from '../../../db/whatsapp/whatsappAccounts.js';
import { listSourceSyncHealth } from '../../../db/source/sourceSyncSchedule.js';
import { WhatsappError } from '../../../connectors/whatsapp/errors.js';
import { HISTORY_CHATS_PER_DISPATCH, type WhatsappSourceSpec } from '../../whatsappSourceDriver.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { runWhatsappWork } from '../../workers/whatsappWork.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { runScheduledCheck, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import type { WhatsappRuntime } from './runtime.js';
import { slot } from './runtime.js';
import { scheduledBrowserRunAllowed } from '../../browser-session/checkRuns.js';
import type { AccountSyncOutcome, RunBackfillResult } from '../../workers/backfill-protocol.js';

export function createWhatsappChecks(r: WhatsappRuntime, startFiles: (account: WhatsappSourceAccount) => void) {
  const { ctx, runs, account, spec, settle } = r;
  const outcomeFor = (
    result: RunBackfillResult,
    accountId: string,
    generation: number,
  ): AccountSyncOutcome | undefined =>
    result.accountOutcomes?.find((outcome) => outcome.accountId === accountId && outcome.generation === generation);
  /** Each accepted page is a safe handoff. Later pages continue the saved stream without reading the page again. */
  async function pagedImport(
    initial: WhatsappSourceSpec,
    signal: AbortSignal,
    reason?: 'boot' | 'automatic',
    maxPages = SCHEDULED_COMMITTED_PAGES,
  ): ReturnType<SourceContext['backfill']> {
    let current = initial;
    let moreHistory = false;
    let result: Awaited<ReturnType<SourceContext['backfill']>> | undefined;
    let verifiedProof: Pick<AccountSyncOutcome, 'recoveryOperation' | 'recoveryFailedAt' | 'verifiedAt'> | undefined;
    const finish = (page: RunBackfillResult): RunBackfillResult => {
      if (!verifiedProof) return page;
      const sourceAccount = initial.sourceAccount;
      const existing = outcomeFor(page, sourceAccount.id, sourceAccount.generation);
      if (existing?.state === 'failed') return page;
      const verified: AccountSyncOutcome = {
        accountId: sourceAccount.id,
        generation: sourceAccount.generation,
        state: existing?.state ?? (page.yielded ? 'yielded' : 'completed'),
        ...(existing ?? {}),
        ...verifiedProof,
      };
      return {
        ...page,
        accountOutcomes: existing
          ? page.accountOutcomes!.map((outcome) => (outcome === existing ? verified : outcome))
          : [...(page.accountOutcomes ?? []), verified],
      };
    };
    for (let page = 0; page < maxPages; page++) {
      result = await runWhatsappWork(initial.sourceAccount.id, 'acquisition', signal, () =>
        ctx.backfill(current, signal, reason, 1),
      );
      const accountOutcome = outcomeFor(result, initial.sourceAccount.id, initial.sourceAccount.generation);
      if (accountOutcome && accountOutcome.state !== 'failed' && accountOutcome.recoveryOperation)
        verifiedProof = {
          recoveryOperation: accountOutcome.recoveryOperation,
          ...(accountOutcome.recoveryFailedAt !== undefined
            ? { recoveryFailedAt: accountOutcome.recoveryFailedAt }
            : {}),
          ...(accountOutcome.verifiedAt !== undefined ? { verifiedAt: accountOutcome.verifiedAt } : {}),
        };
      if (accountOutcome?.state === 'failed') return result;
      if (current.step === 'history') moreHistory = (result as { moreDue?: boolean }).moreDue === true;
      const unreachable = (result as { unreachable?: boolean }).unreachable === true;
      if (!result.yielded || unreachable) {
        if (!unreachable && moreHistory) {
          current = initial;
          continue;
        }
        // A check reads due chats in batches: a check that left due chats reads the next batch at once. A page that
        // did not load ends the check: its due chats are those of an earlier read, and the next check retries.
        if (
          !unreachable &&
          (result as { moreDue?: boolean }).moreDue &&
          initial.step === 'messages' &&
          initial.sync !== false
        ) {
          current = { ...initial, step: 'messages', sync: true };
          continue;
        }
        return finish(result);
      }
      // A run can yield before any import page. Do not consume a page turn or skip that still-requested read on the
      // next dispatch.
      if (result.batchesProcessed === 0) return finish(result);
      current = { ...current, step: 'messages', sync: false };
    }
    return finish({ ...result!, yielded: true });
  }
  /** One account's import through the worker. At most one at a time per account; a second joins it. */
  function runImport(a: WhatsappSourceAccount, o: { sync: boolean }): Promise<void> {
    const key = slot(a.id);
    const joined = runs.running<void>(key);
    if (joined) return joined;
    const abort = new AbortController();
    runs.hold(key, abort);
    const run = (async (): Promise<void> => {
      try {
        const s = await spec(a, 'messages', { sync: o.sync });
        if (!s) return;
        await pagedImport(s, abort.signal);
      } finally {
        runs.drop(key, abort);
      }
    })();
    return runs.track(key, run);
  }

  /**
   * Media downloads and older history run side by side in the background.
   * A second drain after history catches media added after the first ran dry.
   */
  function startFollowUps(a: WhatsappSourceAccount, historyChats: number): void {
    startFiles(a);
    const key = `${slot(a.id)}:history`;
    if (runs.running(key)) return;
    const abort = new AbortController();
    runs.hold(key, abort);
    const run = (async (): Promise<void> => {
      try {
        const s = await spec(a, 'history', { historyChats });
        if (s) await pagedImport(s, abort.signal, 'boot', SCHEDULED_COMMITTED_PAGES);
      } catch (e) {
        if (!abort.signal.aborted) console.warn('[whatsapp] older history paused:', describeSyncError(e));
      } finally {
        runs.drop(key, abort);
        startFiles(a);
      }
    })();
    void runs.track(key, run); // track returns run itself, which catches its failures
  }

  /** Boot: every enabled account with a connected session imports; then history and media. */
  const resume: NonNullable<SourceModule['resume']> = async () => {
    const db = ctx.db;
    if (!db) return;
    const enabled = enabledWhatsappAccounts(db);
    await Promise.all(
      enabled.map(async (stored) => {
        const store = whatsappStoreFor(db, stored.id);
        if (store?.link_state !== 'linked') return;
        const a = account(stored.id);
        try {
          await runImport(a, { sync: true });
          startFollowUps(account(stored.id), HISTORY_CHATS_PER_DISPATCH);
        } catch (e) {
          console.warn('[whatsapp] resume failed:', describeSyncError(e));
        }
      }),
    );
    if (enabled.length) settle();
  };

  const runScheduled: NonNullable<SourceModule['runScheduled']> = (accountId, generation, executionKey, scope) => {
    return runScheduledCheck(ctx, executionKey, async (signal) => {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      const store = whatsappStoreFor(db, accountId);
      if (!store || store.link_state !== 'linked')
        return { state: 'blocked', reason: 'reconnect-required', errorCode: 'sign-in-needed' };
      // Only a connected session is checked; nothing is asked of WhatsApp otherwise (task 9.2). A needs-update account
      // runs only the recovery check of the source that stopped it (D7).
      const session = r.browserState(account(accountId).key);
      if (!scheduledBrowserRunAllowed(session, accountId))
        return {
          state: 'blocked',
          reason: 'reconnect-required',
          errorCode: session === 'needs-update' ? 'needs-update' : 'sign-in-needed',
        };
      const a: WhatsappSourceAccount = { ...account(accountId), generation };
      // After a send (messaging-polish D6): the recent messages of the asked chats only, in one page. No reconciliation,
      // no older history and no other chat.
      if (scope?.conversations.length) {
        const scoped = await spec(a, 'messages', { sync: true, conversations: scope.conversations });
        if (!scoped) return { state: 'blocked', reason: 'unavailable', errorCode: 'whatsapp-store-missing' };
        const read = await pagedImport(scoped, signal, 'automatic', 1);
        if ((read as { unreachable?: boolean }).unreachable)
          throw Object.assign(new WhatsappError('whatsapp-unreachable'), { accountOutcomes: read.accountOutcomes });
        const outcome = outcomeFor(read, accountId, generation);
        if (outcome?.state === 'failed')
          return { state: 'failed', errorCode: outcome.errorCode ?? 'source-check-failed', accountOutcomes: [outcome] };
        return {
          state: read.yielded ? 'yielded' : 'completed',
          ...(read.accountOutcomes ? { accountOutcomes: read.accountOutcomes } : {}),
        };
      }
      const due = listSourceSyncHealth(db).find((row) => row.account_id === accountId)?.reconciliation_due_at;
      const reconciling = due === null || due === undefined || due <= Date.now();
      const s = await spec(a, 'messages', { sync: true });
      if (!s) return { state: 'blocked', reason: 'unavailable', errorCode: 'whatsapp-store-missing' };
      let yielded = false;
      let verifiedProof: Pick<AccountSyncOutcome, 'recoveryOperation' | 'recoveryFailedAt' | 'verifiedAt'> | undefined;
      let latestOutcome: AccountSyncOutcome | undefined;
      const observe = (phase: RunBackfillResult): AccountSyncOutcome | undefined => {
        const outcome = outcomeFor(phase, accountId, generation);
        if (outcome && outcome.state !== 'failed' && outcome.recoveryOperation)
          verifiedProof = {
            recoveryOperation: outcome.recoveryOperation,
            ...(outcome.recoveryFailedAt !== undefined ? { recoveryFailedAt: outcome.recoveryFailedAt } : {}),
            ...(outcome.verifiedAt !== undefined ? { verifiedAt: outcome.verifiedAt } : {}),
          };
        if (outcome && outcome.state !== 'failed') latestOutcome = outcome;
        return outcome;
      };
      const failed = (outcome: AccountSyncOutcome) => ({
        state: 'failed' as const,
        errorCode: outcome.errorCode ?? 'source-check-failed',
        accountOutcomes: [outcome],
      });
      const result = await pagedImport(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
      const messageOutcome = observe(result);
      yielded = !!result.yielded;
      // New media downloads beside reconciliation and older history, not after them.
      startFiles(a);
      // What earlier reads brought is imported; the check itself failed and is retried with backoff.
      if ((result as { unreachable?: boolean }).unreachable)
        throw Object.assign(new WhatsappError('whatsapp-unreachable'), { accountOutcomes: result.accountOutcomes });
      if (messageOutcome?.state === 'failed') return failed(messageOutcome);
      if (reconciling && !yielded) {
        const rec = await spec(a, 'messages', { reconcile: true, sync: false });
        if (rec) {
          const reconciled = await pagedImport(rec, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
          const reconcileOutcome = observe(reconciled);
          if (reconcileOutcome?.state === 'failed') return failed(reconcileOutcome);
          yielded = !!reconciled.yielded;
        }
      }
      if (!yielded) {
        const history = await spec(a, 'history', { historyChats: HISTORY_CHATS_PER_DISPATCH });
        if (history) {
          const older = await pagedImport(history, signal, 'automatic', SCHEDULED_COMMITTED_PAGES).catch(
            (e: unknown) => {
              console.warn('[whatsapp] older history paused:', describeSyncError(e));
              return null;
            },
          );
          if (older) {
            const historyOutcome = outcomeFor(older, accountId, generation);
            // Older history is optional for this check. A failed history pass waits for its own later run.
            if (historyOutcome?.state !== 'failed') {
              observe(older);
              yielded = !!older.yielded;
            }
          }
        }
      }
      startFiles(a);
      const finalOutcome: AccountSyncOutcome | undefined =
        latestOutcome || verifiedProof
          ? {
              accountId,
              generation,
              ...(latestOutcome ?? {}),
              state: yielded ? 'yielded' : 'completed',
              ...verifiedProof,
            }
          : undefined;
      return {
        state: yielded ? 'yielded' : 'completed',
        ...(reconciling ? { reconciliationDueAt: Date.now() + (yielded ? 60_000 : 30 * 60_000) } : {}),
        ...(finalOutcome ? { accountOutcomes: [finalOutcome] } : {}),
      };
    });
  };
  return { runImport, startFollowUps, resume, runScheduled };
}
