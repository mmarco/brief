/** WhatsApp media drain and Content's Retry entry point. */
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { pendingWhatsappFile, whatsappCleanupPage } from '../../../db/whatsapp/whatsappFiles.js';
import type { WhatsappSourceAccount } from '../../../db/whatsapp/whatsappAccounts.js';
import { drainFiles } from '../drainFiles.js';
import type { WhatsappRuntime } from './runtime.js';
import { filesSlot } from './runtime.js';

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
        const s = spec(account(a.id), 'files', { maxFileJobs: 1 });
        if (s) await ctx.backfill(s, signal, 'boot');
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
