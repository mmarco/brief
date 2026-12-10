/** Apple Notes authoritative rows. The original NoteStore is never opened here. */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
/**
 * Logs the code of a failed run in `cleanup_error`, a log field that no page shows (make-source-imports-resilient
 * 14.3, D10). The phase stays as it was, importing or complete, because `accountImporting` reads it; the row's
 * failure comes from the sync status.
 */
export function recordAppleNotesRunFailure(db: Db, accountId: string, code: string): void {
  db.prepare('UPDATE apple_notes_cutover_state SET cleanup_error=? WHERE account_id=?').run(code, accountId);
}
export function completeAppleNotesCutover(db: Db, accountId: string, at: number): void {
  db.prepare(
    "UPDATE apple_notes_cutover_state SET phase='complete',last_success_at=?,cleanup_error=NULL WHERE account_id=?",
  ).run(at, accountId);
}
import { stmt } from '../statements';
import {
  enumerateScopeByTable,
  normalizedColumns,
  readNormalized,
  upsertColumns,
  type NormalizedColumns,
} from '../source/sourceRepositoryHelpers';
import { ensureSourceAccount, getSourceAccount, getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';
import type { SourceRecord } from '../source/sourceRecords';
import { requireSource, type SourcePayloads, type SnapshotScope } from '../../source/contract';
import type { SourceRepository, StoredSource } from '../source/sourceRepository';

type Payload = SourcePayloads['apple-notes'];
interface NoteRow extends NormalizedColumns {
  record_id: string;
  account_id: string;
  native_key: string;
  folder_key: string | null;
  created_at: number | null;
  modified_at: number | null;
  pinned: number;
  timestamp: number | null;
  context: Payload['context'];
  title: string | null;
  body: string;
  body_format: Payload['bodyFormat'];
  body_status: Payload['bodyStatus'];
  preview: string | null;
  deep_link: string | null;
  provider_revision: string | null;
}

export interface AppleNotesStoreBinding {
  epoch: string;
  path: string;
  device: string;
  inode: string;
}

/** The caller must supply a canonical path and stat identity obtained from a read-only source probe. */
export function bindAppleNotesStore(
  db: Db,
  binding: Omit<AppleNotesStoreBinding, 'epoch'>,
  activate = false,
): AppleNotesStoreBinding {
  requireSource(
    binding.path.length > 0 && binding.device.length > 0 && binding.inode.length > 0,
    'invalid-notestore-binding',
  );
  return db
    .transaction(() => {
      const active = stmt(db, 'SELECT epoch,path,device,inode FROM apple_notes_stores WHERE active=1').get() as
        AppleNotesStoreBinding | undefined;
      if (active) {
        if (active.path === binding.path && active.device === binding.device && active.inode === binding.inode)
          return active;
        requireSource(activate, 'notestore-reimport-required');
        for (const account of appleNotesAccounts(db))
          if (getSourceConnection(db, account.id).enabled) setSourceEnabled(db, account.id, false);
        stmt(db, 'UPDATE apple_notes_stores SET active=0 WHERE epoch=?').run(active.epoch);
      }
      requireSource(activate, 'notestore-reimport-required');
      const epoch = randomUUID();
      stmt(db, 'INSERT INTO apple_notes_stores(epoch,path,device,inode,active) VALUES(?,?,?,?,1)').run(
        epoch,
        binding.path,
        binding.device,
        binding.inode,
      );
      return { epoch, ...binding };
    })
    .immediate();
}

export interface AppleNotesAccount {
  id: string;
  account_key: string;
  epoch: string;
  native_key: string;
}
export function appleNotesAccounts(db: Db): AppleNotesAccount[] {
  return stmt(
    db,
    `SELECT s.id,s.account_key,a.epoch,a.native_key FROM source_accounts s
    JOIN apple_notes_accounts a ON a.account_id=s.id ORDER BY s.account_key`,
  ).all() as AppleNotesAccount[];
}
export function selectAppleNotesAccounts(
  db: Db,
  store: AppleNotesStoreBinding,
  nativeKeys: readonly string[],
  activate: boolean,
): AppleNotesAccount[] {
  requireSource(
    new Set(nativeKeys).size === nativeKeys.length && nativeKeys.every((k) => k.length > 0),
    'ambiguous-note-account',
  );
  if (activate) {
    for (const key of nativeKeys) {
      const a = ensureSourceAccount(db, 'apple-notes', JSON.stringify([store.epoch, key]));
      bindAppleNotesAccount(db, a.id, store.epoch, key);
      requireSource(getSourceConnection(db, a.id).phase === 'idle', 'notes-cleanup-pending');
      if (!getSourceConnection(db, a.id).enabled) setSourceEnabled(db, a.id, true);
      stmt(
        db,
        `INSERT INTO apple_notes_cutover_state(account_id,phase) VALUES(?,'importing')
        ON CONFLICT(account_id) DO UPDATE SET phase='importing',cleanup_error=NULL`,
      ).run(a.id);
    }
  }
  return appleNotesAccounts(db).filter((a) => a.epoch === store.epoch && getSourceConnection(db, a.id).enabled);
}

/**
 * The iCloud Notes account of an Apple Account (add-browser-session-sources task 11.4): 1 source account whose key is
 * the Apple Account's address, so the browser account and its 4 Apple sources share 1 key (D12). `activate` enables it
 * and starts its import; otherwise it is returned only while enabled.
 */
export function selectIcloudNotesAccount(
  db: Db,
  store: AppleNotesStoreBinding,
  address: string,
  activate: boolean,
): AppleNotesAccount[] {
  requireSource(address.length > 0, 'empty-account-key');
  if (activate) {
    const a = ensureSourceAccount(db, 'apple-notes', address);
    bindAppleNotesAccount(db, a.id, store.epoch, address);
    requireSource(getSourceConnection(db, a.id).phase === 'idle', 'notes-cleanup-pending');
    if (!getSourceConnection(db, a.id).enabled) setSourceEnabled(db, a.id, true);
    stmt(
      db,
      `INSERT INTO apple_notes_cutover_state(account_id,phase) VALUES(?,'importing')
      ON CONFLICT(account_id) DO UPDATE SET phase='importing',cleanup_error=NULL`,
    ).run(a.id);
  }
  return appleNotesAccounts(db).filter(
    (a) => a.epoch === store.epoch && a.account_key === address && getSourceConnection(db, a.id).enabled,
  );
}

export function appleNotesControlGeneration(db: Db): number {
  return (stmt(db, 'SELECT generation FROM apple_notes_control WHERE singleton=1').get() as { generation: number })
    .generation;
}
export function advanceAppleNotesControl(db: Db): number {
  stmt(db, 'UPDATE apple_notes_control SET generation=generation+1 WHERE singleton=1').run();
  return appleNotesControlGeneration(db);
}
function selectedNotesAccounts(db: Db, accountId?: string): AppleNotesAccount[] {
  const accounts = appleNotesAccounts(db);
  const targets = accountId === undefined ? accounts : accounts.filter((a) => a.id === accountId);
  requireSource(accountId === undefined || targets.length === 1, 'unknown-notes-account');
  return targets;
}
export function startAppleNotesDisconnect(db: Db, accountId?: string): void {
  db.transaction(() => {
    const targets = selectedNotesAccounts(db, accountId);
    // An unfinished deletion may begin again: that is how a retry resumes its stages.
    for (const account of targets)
      requireSource(['idle', 'deleting'].includes(getSourceConnection(db, account.id).phase), 'notes-cleanup-pending');
    advanceAppleNotesControl(db);
    stmt(db, 'INSERT OR IGNORE INTO apple_notes_disconnect_pending(singleton) VALUES(1)').run();
    for (const account of targets) {
      setSourceEnabled(db, account.id, false);
      stmt(db, "UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
    }
  }).immediate();
}
export function keepAppleNotesData(db: Db, accountId?: string): void {
  db.transaction(() => {
    const targets = selectedNotesAccounts(db, accountId);
    for (const account of targets)
      requireSource(getSourceConnection(db, account.id).phase === 'idle', 'notes-cleanup-pending');
    advanceAppleNotesControl(db);
    for (const account of targets) setSourceEnabled(db, account.id, false);
  }).immediate();
}

export function bindAppleNotesAccount(db: Db, accountId: string, epoch: string, nativeKey: string): void {
  requireSource(getSourceAccount(db, accountId).source === 'apple-notes', 'source-mismatch');
  requireSource(nativeKey.length > 0, 'empty-account-key');
  const store = stmt(db, 'SELECT epoch FROM apple_notes_stores WHERE epoch=? AND active=1').get(epoch);
  requireSource(store, 'notestore-reimport-required');
  stmt(
    db,
    `INSERT INTO apple_notes_accounts(account_id,epoch,native_key) VALUES(?,?,?)
    ON CONFLICT(account_id) DO NOTHING`,
  ).run(accountId, epoch, nativeKey);
  const saved = stmt(db, 'SELECT epoch,native_key FROM apple_notes_accounts WHERE account_id=?').get(accountId) as {
    epoch: string;
    native_key: string;
  };
  requireSource(saved.epoch === epoch && saved.native_key === nativeKey, 'note-account-binding-conflict');
}

function validateScope(scope: SnapshotScope): void {
  requireSource(scope.kind === 'account', 'unsupported-note-scope');
}

export const appleNotesRepository: SourceRepository = {
  source: 'apple-notes',
  publicationPolicy: 'per-page',
  validateScope,
  write(db, record, stored) {
    requireSource(db.inTransaction, 'apple-notes-transaction-required');
    const p = stored.payload;
    requireSource(p.source === 'apple-notes', 'source-mismatch');
    const binding = stmt(db, 'SELECT epoch,native_key FROM apple_notes_accounts WHERE account_id=?').get(
      record.account_id,
    ) as { epoch: string; native_key: string } | undefined;
    requireSource(
      binding && binding.epoch === p.storeEpoch && binding.native_key === p.accountKey,
      'note-account-binding-conflict',
    );
    if (p.folderKey !== null) {
      // A note whose folder name is not known (null) keeps the held name and parent: '' never replaces a name.
      stmt(
        db,
        `INSERT INTO apple_notes_folders(account_id,folder_key,parent_key,name) VALUES(?,?,?,?)
        ON CONFLICT(account_id,folder_key) DO UPDATE SET
          parent_key=CASE WHEN excluded.name='' THEN coalesce(excluded.parent_key,apple_notes_folders.parent_key)
            ELSE excluded.parent_key END,
          name=CASE WHEN excluded.name='' THEN apple_notes_folders.name ELSE excluded.name END`,
      ).run(record.account_id, p.folderKey, p.folderParentKey, p.folderName ?? '');
    }
    const row: NoteRow = {
      record_id: record.id,
      account_id: record.account_id,
      native_key: p.nativeKey,
      folder_key: p.folderKey,
      created_at: p.createdAt,
      modified_at: p.modifiedAt,
      pinned: Number(p.pinned),
      timestamp: p.timestamp,
      context: p.context,
      title: p.title,
      body: p.body,
      body_format: p.bodyFormat,
      body_status: p.bodyStatus,
      preview: p.preview ?? null,
      deep_link: p.deepLink ?? null,
      provider_revision: p.providerRevision ?? null,
      ...normalizedColumns(stored.normalized),
    };
    upsertColumns(db, 'apple_notes_notes', row);
  },
  readStored(db, record): StoredSource | undefined {
    const r = stmt(db, 'SELECT * FROM apple_notes_notes WHERE record_id=? AND account_id=?').get(
      record.id,
      record.account_id,
    ) as NoteRow | undefined;
    if (!r) return;
    const a = stmt(db, 'SELECT epoch,native_key FROM apple_notes_accounts WHERE account_id=?').get(
      record.account_id,
    ) as { epoch: string; native_key: string } | undefined;
    requireSource(a, 'source-registry-inconsistent');
    const f =
      r.folder_key === null
        ? undefined
        : (stmt(db, 'SELECT parent_key,name FROM apple_notes_folders WHERE account_id=? AND folder_key=?').get(
            record.account_id,
            r.folder_key,
          ) as { parent_key: string | null; name: string } | undefined);
    requireSource(r.folder_key === null || f, 'source-registry-inconsistent');
    const payload: Payload = {
      source: 'apple-notes',
      nativeKey: r.native_key,
      storeEpoch: a.epoch,
      accountKey: a.native_key,
      folderKey: r.folder_key,
      folderName: f?.name ?? null,
      folderParentKey: f?.parent_key ?? null,
      pinned: !!r.pinned,
      createdAt: r.created_at,
      modifiedAt: r.modified_at,
      timestamp: r.timestamp,
      context: r.context,
      title: r.title,
      body: r.body,
      bodyFormat: r.body_format,
      bodyStatus: r.body_status,
      ...(r.preview === null ? {} : { preview: r.preview }),
      ...(r.deep_link === null ? {} : { deepLink: r.deep_link }),
      ...(r.provider_revision === null ? {} : { providerRevision: r.provider_revision }),
    };
    return { payload, normalized: readNormalized(r) };
  },
  remove(db, record) {
    requireSource(db.inTransaction, 'apple-notes-transaction-required');
    stmt(db, 'DELETE FROM apple_notes_notes WHERE record_id=? AND account_id=?').run(record.id, record.account_id);
  },
  enumerateScope(db, account, scope, after, limit): SourceRecord[] {
    validateScope(scope);
    return enumerateScopeByTable(db, 'apple_notes_notes', account, scope, after, limit);
  },
};
