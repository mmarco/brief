/** WhatsApp imports, boot resume and scheduled checks. */
import {
  enabledWhatsappAccounts,
  whatsappStoreFor,
  type WhatsappSourceAccount,
} from '../../../db/whatsapp/whatsappAccounts.js';
import { listSourceSyncHealth } from '../../../db/source/sourceSyncSchedule.js';
import { WacliError } from '../../../connectors/whatsapp/wacli-client.js';
import { HISTORY_CHATS_PER_DISPATCH, type WhatsappSourceSpec } from '../../whatsappSourceDriver.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { runWhatsappWork } from '../../workers/whatsappWork.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { runScheduledCheck, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import type { WhatsappRuntime } from './runtime.js';
import { isLinkLost, slot } from './runtime.js';

/** How long a scheduled check waits while a pairing's first history sync holds the account's store. */
const BOOTSTRAP_RECHECK_MS = 60_000;

export function createWhatsappChecks(r: WhatsappRuntime, startFiles: (account: WhatsappSourceAccount) => void) {
  const { ctx, runs, account, spec, settle } = r;
  /** Each accepted page is a safe handoff. Later pages continue the saved stream without repeating a helper sync/history request. */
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
      if (!result.yielded || (result as { unreachable?: boolean }).unreachable) return result;
      // A helper lock can yield before sync or any import page. Do not consume
      // a page turn or skip that still-requested sync on the next dispatch.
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
        const s = spec(a, 'messages', { sync: o.sync });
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
        const s = spec(a, 'history', { historyChats });
        if (s) await pagedImport(s, abort.signal, 'boot');
      } catch (e) {
        if (!abort.signal.aborted) console.warn('[whatsapp] older history paused:', describeSyncError(e));
        if (isLinkLost(e)) ctx.statusChanged?.();
      } finally {
        runs.drop(key, abort);
        startFiles(a);
      }
    })();
    void runs.track(key, run); // track returns run itself, which catches its failures
  }

  /** Boot: every enabled, still-linked account syncs and imports; then history and media. */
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
          if (isLinkLost(e)) ctx.statusChanged?.();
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
        return { state: 'blocked', reason: 'reconnect-required', errorCode: 'whatsapp-link-lost' };
      // The pairing helper still holds the new store for WhatsApp's first sync; Connect imports right after it.
      if (r.bootstrapping.has(accountId)) return { state: 'deferred', notBefore: Date.now() + BOOTSTRAP_RECHECK_MS };
      const a: WhatsappSourceAccount = { ...account(accountId), generation };
      const due = listSourceSyncHealth(db).find((row) => row.account_id === accountId)?.reconciliation_due_at;
      const reconciling = due === null || due === undefined || due <= Date.now();
      const s = spec(a, 'messages', { sync: true });
      if (!s) return { state: 'blocked', reason: 'unavailable', errorCode: 'whatsapp-store-missing' };
      let yielded = false;
      try {
        const result = await pagedImport(s, signal, 'automatic', SCHEDULED_COMMITTED_PAGES);
        yielded = !!result.yielded;
        // New media downloads beside reconciliation and older history, not after them.
        startFiles(a);
        // What was already in the store is imported; the check itself failed and is retried with backoff.
        if ((result as { unreachable?: boolean }).unreachable) throw new WacliError('whatsapp-unreachable');
        if (reconciling && !yielded) {
          const rec = spec(a, 'messages', { reconcile: true, sync: false });
          if (rec) yielded = !!(await pagedImport(rec, signal, 'automatic', SCHEDULED_COMMITTED_PAGES)).yielded;
        }
        if (!yielded) {
          const history = spec(a, 'history', { historyChats: HISTORY_CHATS_PER_DISPATCH });
          if (history)
            yielded = !!(
              await pagedImport(history, signal, 'automatic', SCHEDULED_COMMITTED_PAGES).catch((e: unknown) => {
                if (isLinkLost(e)) throw e;
                console.warn('[whatsapp] older history paused:', describeSyncError(e));
                return { yielded: false };
              })
            ).yielded;
        }
      } catch (e) {
        if (isLinkLost(e)) {
          ctx.statusChanged?.();
          return { state: 'blocked', reason: 'reconnect-required', errorCode: 'whatsapp-link-lost' };
        }
        throw e;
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
