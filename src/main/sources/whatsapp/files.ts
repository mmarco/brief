/** WhatsApp media drain and Content's Retry entry point. */
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { pendingWhatsappFile, whatsappCleanupPage, whatsappFileEngine } from '../../../db/whatsapp/whatsappFiles.js';
import type { WhatsappSourceAccount } from '../../../db/whatsapp/whatsappAccounts.js';
import { drainFiles, fileBatch } from '../drainFiles.js';
import type { WhatsappRuntime } from './runtime.js';
import { filesSlot } from './runtime.js';
import { runWhatsappWork } from '../../workers/whatsappWork.js';

export function createWhatsappFiles(r: WhatsappRuntime) {
  const { ctx, account, spec } = r;
  /** Download pending media of one account, one file per worker request. */
  function startFiles(a: WhatsappSourceAccount): void {
    void drainFiles(ctx, {
      key: filesSlot(a.id),
      label: 'whatsapp',
      tolerateFailures: true,
      settleQuietly: true,
      // A copy journaled for removal (a message deleted in WhatsApp, D89) is work too:
      // a pass runs the cleanup even when no download is waiting.
      remaining: () => {
        if (!ctx.db) return '';
        const next = pendingWhatsappFile(ctx.db, a.id)?.id ?? '',
          removal = whatsappCleanupPage(ctx.db, a.id)[0]?.id ?? '';
        return next || removal ? `${next}|${removal}` : '';
      },
      batch: async (signal) => {
        const s = await spec(account(a.id), 'files', { maxFileJobs: 1 });
        if (!s) return;
        // Each download is 1 turn of the account's page, so a queued send gets the next turn (task 9.4). The drain
        // learns the item code of a file that the page could not read (make-source-imports-resilient D9).
        return fileBatch(
          {
            next: () => (ctx.db ? pendingWhatsappFile(ctx.db, a.id)?.id : undefined),
            tryOf: (id) => (ctx.db ? whatsappFileEngine.tryOf(ctx.db, id) : undefined),
          },
          () => runWhatsappWork(a.id, 'acquisition', signal, () => ctx.backfill(s, signal, 'boot')),
        );
      },
    });
  }

  /** Content's Retry on a download: drain that account's pending media. */
  function retryDownloads(accountId: string): void {
    const db = ctx.db;
    if (!db || !getSourceConnection(db, accountId).enabled) return;
    startFiles(account(accountId));
  }
  return { startFiles, retryDownloads };
}
