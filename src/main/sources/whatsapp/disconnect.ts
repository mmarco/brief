/** Account folder cleanup, stop and shared retention release for WhatsApp. */
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  boundWhatsappAccountIds,
  forgetWhatsappStore,
  whatsappAccounts,
  whatsappStoreFor,
} from '../../../db/whatsapp/whatsappAccounts.js';
import { whatsappCleanupPage } from '../../../db/whatsapp/whatsappFiles.js';
import { sourceFilesRoot } from '../../env.js';
import { cleanupWhatsappFiles } from '../../storage/whatsappFileStore.js';
import { settleBounded } from '../context.js';
import { whatsappStoreOwnership } from '../../workers/whatsappWorkOwnership.js';
import type { SourceModule } from '../module.js';
import type { WhatsappRuntime } from './runtime.js';
import { filesSlot, PAIR_SLOT, slot } from './runtime.js';

export function createWhatsappDisconnect(r: WhatsappRuntime) {
  const { ctx, runs, storeDirFor } = r;
  /** Remove an account's Brief-owned folder and its binding row. WhatsApp itself is not contacted. */
  const removeStore = async (accountId: string): Promise<void> => {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    await rm(storeDirFor(accountId), { recursive: true, force: true });
    forgetWhatsappStore(db, accountId);
  };

  /**
   * Boot, after pending deletions: work folders that no binding names are removed, as for Slack. The ownership files
   * beside a folder (`<folder>.brief-*`) belong to the work ownership and stay.
   */
  const afterReplay: NonNullable<SourceModule['afterReplay']> = async () => {
    const db = ctx.db;
    if (!db) return;
    const root = storeDirFor('');
    let names: string[] = [];
    try {
      names = await readdir(root);
    } catch {
      return;
    }
    const bound = boundWhatsappAccountIds(db);
    for (const name of names) {
      if (bound.has(name) || name.includes('.brief-')) continue;
      await rm(join(root, name), { recursive: true, force: true });
    }
  };

  const stop: NonNullable<SourceModule['stop']> = async () => {
    runs.abort(PAIR_SLOT);
    await settleBounded(runs.running(PAIR_SLOT));
  };

  const retention: SourceModule['retention'] = {
    async quiesce(accountId) {
      const prefix = accountId === undefined ? 'whatsapp:' : slot(accountId);
      runs.abortPrefix(prefix);
      if (accountId !== undefined) runs.abort(filesSlot(accountId));
      for (const key of [...runs.keys(prefix), ...(accountId !== undefined ? runs.keys(filesSlot(accountId)) : [])])
        await settleBounded(runs.running(key));
      const db = ctx.db;
      if (!db) return;
      const ids = accountId === undefined ? whatsappAccounts(db).map((a) => a.id) : [accountId];
      for (const id of ids) {
        const store = whatsappStoreFor(db, id);
        if (store) await whatsappStoreOwnership.quiesce(storeDirFor(store.account_id));
      }
    },
    /**
     * Both modes remove the account's Brief-owned folder and its binding. Disconnect ends nothing at WhatsApp: the
     * shared Disconnect removes WhatsApp's site data (D11), and the account's send receipts are in Brief's database.
     */
    async release(_mode, _replay, scope) {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      const ids = scope.allAccounts ? whatsappAccounts(db).map((a) => a.id) : scope.accountIds;
      for (const id of ids) {
        const store = whatsappStoreFor(db, id);
        if (store) await removeStore(store.account_id);
      }
    },
    async cleanupFiles(accountId) {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      await cleanupWhatsappFiles(db, sourceFilesRoot('whatsapp'), accountId);
      if (whatsappCleanupPage(db, accountId).length) throw new Error('file-cleanup-pending');
    },
  };
  return { afterReplay, stop, retention };
}
