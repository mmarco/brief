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

export function createWhatsappChecks(r: WhatsappRuntime, startFiles: (account: WhatsappSourceAccount) => void) {
  const { ctx, runs, account, spec, settle } = r;
  /** Each accepted page is a safe handoff. Later pages continue the saved stream without reading the page again. */
  async function pagedImport(
    initial: WhatsappSourceSpec,
    signal: AbortSignal,
    reason?: 'boot' | 'automatic',
    maxPages = Number.POSITIVE_INFINITY,
  ): ReturnType<SourceContext['backfill']> {
    let current = initial;
    let result: Awaited<ReturnType<SourceContext['backfill']>> | undefined;
    for (let page = 0; page < maxPages; page++) {
      result = await runWhatsappWork(initial.sourceAccount.id, 'acquisition', signal, () =>
        ctx.backfill(current, signal, reason, 1),
      );
      const unreachable = (result as { unreachable?: boolean }).unreachable === true;
      if (!result.yielded || unreachable) {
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
        return result;
      }
      // A run can yield before any import page. Do not consume a page turn or skip that still-requested read on the
      // next dispatch.
      if (result.batchesProcessed === 0) return result;
      current = { ...current, step: 'messages', sync: false };
    }
    return { ...result!, yielded: true };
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
        if (s) await pagedImport(s, abort.signal, 'boot');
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

  const runScheduled: NonNullable<SourceModule['runScheduled']> = (accountId, generation, executionKey) => {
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
      const due = listSourceSyncHealth(db).find((row) => row.account_id === accountId)?.reconciliation_due_at;
      const reconciling = due === null || due === undefined || due <= Date.now();
      const s = await spec(a, 'messages', { sync: true });
      if (!s) return { state: 'blocked', reason: 'unavailable', errorCode: 'whatsapp-store-missing' };
      let yielded = false;
      const result = await pagedImport(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
      yielded = !!result.yielded;
      // New media downloads beside reconciliation and older history, not after them.
      startFiles(a);
      // What earlier reads brought is imported; the check itself failed and is retried with backoff.
      if ((result as { unreachable?: boolean }).unreachable) throw new WhatsappError('whatsapp-unreachable');
      if (reconciling && !yielded) {
        const rec = await spec(a, 'messages', { reconcile: true, sync: false });
        if (rec) yielded = !!(await pagedImport(rec, signal, 'automatic', SCHEDULED_COMMITTED_PAGES)).yielded;
      }
      if (!yielded) {
        const history = await spec(a, 'history', { historyChats: HISTORY_CHATS_PER_DISPATCH });
        if (history)
          yielded = !!(
            await pagedImport(history, signal, 'automatic', SCHEDULED_COMMITTED_PAGES).catch((e: unknown) => {
              console.warn('[whatsapp] older history paused:', describeSyncError(e));
              return { yielded: false };
            })
          ).yielded;
      }
      startFiles(a);
      return {
        state: yielded ? 'yielded' : 'completed',
        ...(reconciling ? { reconciliationDueAt: Date.now() + (yielded ? 60_000 : 30 * 60_000) } : {}),
      };
    });
  };
  return { runImport, startFollowUps, resume, runScheduled };
}
