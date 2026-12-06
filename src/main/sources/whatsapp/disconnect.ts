/** Store cleanup, stop and shared retention release for WhatsApp. */
import {
  forgetWhatsappStore,
  unboundWhatsappStores,
  whatsappAccounts,
  whatsappStoreFor,
} from '../../../db/whatsapp/whatsappAccounts.js';
import { whatsappCleanupPage } from '../../../db/whatsapp/whatsappFiles.js';
import { whatsappAcceptedStoreOwner } from '../../../db/whatsapp/whatsappStoreReleaseProofs.js';
import { sourceFilesRoot } from '../../env.js';
import { cleanupWhatsappFiles } from '../../storage/whatsappFileStore.js';
import { settleBounded } from '../context.js';
import { whatsappStoreOwnership } from '../../workers/whatsappWorkOwnership.js';
import type { SourceModule } from '../module.js';
import { releaseStore, storeDirFor } from './pairing.js';
import { clearReleasedStoreMarker } from './storeDisposal.js';
import type { WhatsappRuntime } from './runtime.js';
import { filesSlot, PAIR_SLOT, slot } from './runtime.js';
import type { createWhatsappSending } from './sending.js';
import { getSourceConnection } from '../../../db/source/sourceAccounts.js';

export function createWhatsappDisconnect(r: WhatsappRuntime, sending: ReturnType<typeof createWhatsappSending>) {
  const { ctx, runs, helper, unlinkUnconfirmed } = r;
  /** Boot, after pending deletions: stores left pairing by a crash are unlinked and removed. */
  const afterReplay: NonNullable<SourceModule['afterReplay']> = async () => {
    const db = ctx.db;
    if (!db) return;
    for (const store of unboundWhatsappStores(db)) {
      const owner = whatsappAcceptedStoreOwner(db, store.store_epoch);
      await releaseStore(
        helper(),
        storeDirFor(helper(), store.store_id),
        true,
        'keep',
        owner ? r.sendingContext(owner.accountId, 'preserve', owner.generation, store) : undefined,
        owner ? () => sending.prepareWhatsappStoreRelease(owner.accountId, owner.generation, 'keep', store) : undefined,
      );
      forgetWhatsappStore(db, store.store_id);
      await clearReleasedStoreMarker(storeDirFor(helper(), store.store_id));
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
      // A pairing whose helper still holds this account's new store for the first sync ends that sync now.
      const pairing = accountId !== undefined && r.bootstrapping.has(accountId) ? [PAIR_SLOT] : [];
      for (const key of pairing) runs.abort(key);
      for (const key of [
        ...runs.keys(prefix),
        ...(accountId !== undefined ? runs.keys(filesSlot(accountId)) : []),
        ...pairing,
      ])
        await settleBounded(runs.running(key));
      const db = ctx.db;
      if (!db) return;
      const ids = accountId === undefined ? whatsappAccounts(db).map((a) => a.id) : [accountId];
      for (const id of ids) {
        const store = whatsappStoreFor(db, id);
        if (store) await whatsappStoreOwnership.quiesce(storeDirFor(helper(), store.store_id));
      }
    },
    /** D91: both modes unlink best effort and delete the whole helper store. */
    async release(mode, _replay, scope) {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      const ids = scope.allAccounts ? whatsappAccounts(db).map((a) => a.id) : scope.accountIds;
      for (const id of ids) {
        const store = whatsappStoreFor(db, id);
        if (!store) continue;
        const generation = getSourceConnection(db, id).generation;
        const confirmed = await releaseStore(
          helper(),
          storeDirFor(helper(), store.store_id),
          store.link_state === 'linked',
          mode,
          r.sendingContext(id, 'preserve', generation),
          () => sending.prepareWhatsappStoreRelease(id, generation, mode),
        );
        if (!confirmed && store.link_state === 'linked') unlinkUnconfirmed.add(id);
        else unlinkUnconfirmed.delete(id);
        forgetWhatsappStore(db, store.store_id);
        await clearReleasedStoreMarker(storeDirFor(helper(), store.store_id));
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
