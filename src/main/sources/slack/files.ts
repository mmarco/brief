import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { retentionOperations } from '../../../db/source/sourceRetentionOperations.js';
import { slackAccount, type SlackSourceAccount } from '../../../db/slack/slackAccounts.js';
import { pendingSlackFile, slackCleanupPage, slackFileEngine } from '../../../db/slack/slackFiles.js';
import { SourceContractError } from '../../../source/contract.js';
import { sourceFilesRoot } from '../../env.js';
import { freeSlackSpace } from '../../storage/slackFileStore.js';
import { safeSyncError } from '../../sourceSyncErrors.js';
import { settleBounded } from '../context.js';
import { drainFiles, fileBatch } from '../drainFiles.js';
import type { SlackRuntime } from './runtime.js';
import { filesSlot } from './runtime.js';
export function createSlackFiles(r: SlackRuntime) {
  const { ctx, runs, freeing, now, db, account, spec } = r;
  /**
   * Download pending files of one workspace, one per worker request; held
   * while Free up space runs and while Slack has the workspace paused (D119).
   * A pause stops the drain; the first scheduled check after it ends (the
   * scheduler plans one for the pause's end) starts it again.
   */
  function startFiles(a: SlackSourceAccount): void {
    if (freeing.has(a.id)) return;
    void drainFiles(ctx, {
      key: filesSlot(a.id),
      label: 'slack',
      tolerateFailures: true,
      settleQuietly: true,
      remaining: () => {
        if (!ctx.db) return '';
        const next = pendingSlackFile(ctx.db, a.id)?.id ?? '',
          removal = slackCleanupPage(ctx.db, a.id)[0]?.id ?? '';
        return next || removal ? `${next}|${removal}` : '';
      },
      ready: () => {
        const until = ctx.db ? (slackAccount(ctx.db, a.id)?.paused_until ?? null) : null;
        return !(until && until > now());
      },
      batch: async (signal) => {
        const s = await spec(account(a.id), 'files', { maxFileJobs: 1 });
        if (!s) return;
        // The drain learns the item code of a file that Slack did not give (make-source-imports-resilient D9).
        return fileBatch(
          {
            next: () => (ctx.db ? pendingSlackFile(ctx.db, a.id)?.id : undefined),
            tryOf: (id) => (ctx.db ? slackFileEngine.tryOf(ctx.db, id) : undefined),
          },
          async () => {
            const result = (await ctx.backfill(s, signal, 'boot')) as { pausedUntil?: number };
            // Slack paused the workspace mid-download: Settings says so.
            if (result.pausedUntil) ctx.statusChanged?.();
          },
        );
      },
    });
  }

  /** How long a confirmed Free up space waits for the workspace's file run to let go of its slot. */
  const FREE_WAIT_STEPS = 40;
  const FREE_WAIT_MS = 250;
  /**
   * Free up space (D120): the user confirmed in Settings. A workspace that
   * imports frees through the worker, beside its downloads. A disconnected one
   * whose data was kept has no session, and needs none: the cleanup is local,
   * so it runs here. Refused while a Disconnect of it is
   * pending or its data is being deleted.
   */
  async function freeFiles(accountId: string): Promise<{ files: number; bytes: number }> {
    const d = db();
    const connection = getSourceConnection(d, accountId);
    const pending = retentionOperations(d).some(
      (op) => op.source === 'slack' && (op.allAccounts || op.accountIds.includes(accountId)),
    );
    if (pending || connection.phase === 'deleting') throw new SourceContractError('slack-cleanup-pending');
    if (!connection.enabled) {
      const freed = await freeSlackSpace(d, sourceFilesRoot('slack'), accountId, now());
      ctx.statusChanged?.();
      return freed;
    }
    // The workspace's file run holds the same worker slot: pause it, free, then let downloads go on.
    freeing.add(accountId);
    try {
      runs.abort(filesSlot(accountId));
      await settleBounded(runs.running(filesSlot(accountId)));
      const s = await spec(account(accountId), 'free-files').catch(() => null);
      // No connected page: the cleanup is local and needs none, so it runs here, downloads held.
      if (!s) return await freeSlackSpace(d, sourceFilesRoot('slack'), accountId, now());
      for (let attempt = 0; ; attempt++) {
        try {
          const result = (await ctx.backfill(s, undefined, 'manual')) as { freed?: { files: number; bytes: number } };
          return result.freed ?? { files: 0, bytes: 0 };
        } catch (e) {
          // A cancelled download can hold the worker's slot a moment longer: the user's confirmed request waits for it.
          if (safeSyncError(e).code !== 'slack-import-already-running' || attempt >= FREE_WAIT_STEPS) throw e;
          await new Promise((r) => setTimeout(r, FREE_WAIT_MS));
        }
      }
    } finally {
      freeing.delete(accountId);
      ctx.statusChanged?.();
      if (getSourceConnection(d, accountId).enabled) startFiles(account(accountId));
    }
  }

  /** Content's Retry or a message opened: drain that workspace's pending files. */
  function retryDownloads(accountId: string): void {
    if (!ctx.db || !getSourceConnection(ctx.db, accountId).enabled) return;
    startFiles(account(accountId));
  }
  return { startFiles, freeFiles, retryDownloads };
}
