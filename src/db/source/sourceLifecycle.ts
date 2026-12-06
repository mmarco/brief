/**
 * A source record's lifecycle (retain-deleted-source-records): current, Deleted
 * at source or Deleted from Brief, with an epoch that advances on every
 * transition. Rows are created lazily by version capture, source deletion and
 * local purge (migration 079 adds none); a live record without a row is current
 * at epoch 0. Every function participates in the caller's transaction.
 *
 * Records the registry tombstoned before this upgrade have no row and no
 * retained content: they read as unknown (null), never current, and are never
 * labelled Deleted at source from the registry alone (the bounded upgrade
 * converts them; design Decision 6).
 */
import { stmt } from '../statements';
import type { Db } from '../index';
import { retainedDeletedSql, type SourceRecord } from './sourceRecords';
import { retainedStarToLocal } from '../stars/messageStarLifecycle';
import { fingerprint } from '../../source/fingerprint';
import { requireSource, type SourceKind } from '../../source/contract';
import type {
  SourceDeletionEvidence,
  SourceLifecycleState,
  SourceLifecycleStatus,
} from '../../shared/web/sourceLifecycle';

interface LifecycleRow {
  state: SourceLifecycleState;
  epoch: number;
  deletion_reason: string | null;
  source_deleted_at: number | null;
  observed_at: number | null;
}

/**
 * The record's lifecycle, or null when Brief holds no lifecycle for it: no
 * lifecycle row and no live registry row (unknown, or tombstoned before this
 * upgrade with nothing retained).
 */
export function getSourceLifecycle(db: Db, recordId: string): SourceLifecycleStatus | null {
  const row = stmt(
    db,
    'SELECT state,epoch,deletion_reason,source_deleted_at,observed_at FROM source_record_lifecycle WHERE record_id=?',
  ).get(recordId) as LifecycleRow | undefined;
  if (row)
    return {
      state: row.state,
      epoch: row.epoch,
      reason: row.deletion_reason,
      sourceDeletedAt: row.source_deleted_at,
      observedAt: row.observed_at,
    };
  const known = stmt(
    db,
    "SELECT 1 FROM source_records WHERE id=? AND state='live' UNION ALL SELECT 1 FROM source_record_versions WHERE record_id=? LIMIT 1",
  ).get(recordId, recordId);
  return known ? { state: 'current', epoch: 0, reason: null, sourceDeletedAt: null, observedAt: null } : null;
}

/** Delete from Brief was accepted for the record: nothing may read or recreate its content. */
export function isRecordPurged(db: Db, recordId: string): boolean {
  return (
    stmt(db, "SELECT 1 FROM source_record_lifecycle WHERE record_id=? AND state='deleted-from-brief'").get(recordId) !==
    undefined
  );
}

/**
 * Point the record's lifecycle at its newest retained version, creating the row
 * (current, epoch 0) on first capture. A new version is not a lifecycle
 * transition: state and epoch are unchanged.
 */
export function setCurrentSourceVersion(db: Db, record: SourceRecord, versionId: string, now: number): void {
  stmt(
    db,
    `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,current_version_id,updated_at)
     VALUES(?,?,?,'current',0,?,?)
     ON CONFLICT(record_id) DO UPDATE SET current_version_id=excluded.current_version_id,updated_at=excluded.updated_at`,
  ).run(record.id, record.kind, record.account_id, versionId, now);
}

/**
 * The content-free identity a purge suppresses: a digest of the source, the
 * canonical account key (stable across account removal and reconnect) and the
 * record's native key. The suppression table stores only this and the source.
 */
export function sourceIdentityDigest(source: SourceKind, accountKey: string, nativeKey: string): string {
  return fingerprint([source, accountKey, nativeKey]);
}

/**
 * Delete from Brief suppressed this exact identity: the source, the canonical account key and the native key
 * (`sourceIdentityDigest`), so two accounts that share native IDs stay distinct and a removed and recreated account
 * keeps the suppression. Sync, Reimport, restoration and reconnect consult it before recreating anything.
 */
export function isSourceIdentitySuppressed(
  db: Db,
  source: SourceKind,
  canonicalAccountKey: string,
  nativeKey: string,
): boolean {
  if (!hasRetainedVersionStore(db)) return false;
  return (
    stmt(db, 'SELECT 1 FROM source_record_suppressions WHERE source=? AND identity_digest=?').get(
      source,
      sourceIdentityDigest(source, canonicalAccountKey, nativeKey),
    ) !== undefined
  );
}

/** Record the content-free suppression of one verified identity (idempotent). */
export function suppressSourceIdentity(
  db: Db,
  source: SourceKind,
  canonicalAccountKey: string,
  nativeKey: string,
  now: number,
): void {
  stmt(db, 'INSERT OR IGNORE INTO source_record_suppressions(source,identity_digest,created_at) VALUES(?,?,?)').run(
    source,
    sourceIdentityDigest(source, canonicalAccountKey, nativeKey),
    now,
  );
}

/**
 * Delete from Brief was accepted: the record becomes Deleted from Brief at the next epoch with its purge pending,
 * whatever state it was in, and keeps no version pointer. The row is content-free (state, epoch, purge state) and
 * stays after cleanup, so the capture and read fences keep holding. Returns the new epoch.
 */
export function markDeletedFromBrief(
  db: Db,
  record: { id: string; source: SourceKind; accountId: string | null },
  now: number,
): number {
  requireSource(db.inTransaction, 'source-lifecycle-transaction-required');
  stmt(
    db,
    `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,current_version_id,purge_state,updated_at)
     VALUES(@id,@source,@account,'deleted-from-brief',1,NULL,'pending',@now)
     ON CONFLICT(record_id) DO UPDATE SET state='deleted-from-brief',epoch=epoch+1,current_version_id=NULL,
       purge_state='pending',updated_at=@now`,
  ).run({ id: record.id, source: record.source, account: record.accountId, now });
  return (stmt(db, 'SELECT epoch FROM source_record_lifecycle WHERE record_id=?').get(record.id) as { epoch: number })
    .epoch;
}

/** The purge's progress on a Deleted from Brief record (pending, failed or complete); never changes its state. */
export function setRecordPurgeState(
  db: Db,
  recordId: string,
  state: 'pending' | 'failed' | 'complete',
  now: number,
): void {
  stmt(
    db,
    "UPDATE source_record_lifecycle SET purge_state=?,updated_at=? WHERE record_id=? AND state='deleted-from-brief'",
  ).run(state, now, recordId);
}

/**
 * A source owner's verified deletion of an imported record: mark it Deleted at
 * source with the evidence, keeping its retained versions and current version
 * pointer, and advance the epoch. Only the source's existing deletion authority
 * calls this (ingestion's explicit deletions, authoritative snapshots and
 * marked upserts); it writes nothing to the registry or the source's tables.
 * Idempotent: a repeated deletion keeps the first evidence and epoch. A record
 * whose Delete from Brief was accepted stays Deleted from Brief (local purge
 * wins).
 */
export function retainSourceDeletion(db: Db, record: SourceRecord, evidence: SourceDeletionEvidence): void {
  requireSource(db.inTransaction, 'source-lifecycle-transaction-required');
  const moved = stmt(
    db,
    `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,deletion_reason,source_deleted_at,observed_at,updated_at)
     VALUES(@id,@source,@account,'deleted-at-source',1,@reason,@deletedAt,@observedAt,@observedAt)
     ON CONFLICT(record_id) DO UPDATE SET state='deleted-at-source',epoch=epoch+1,deletion_reason=@reason,
       source_deleted_at=@deletedAt,observed_at=@observedAt,updated_at=@observedAt
     WHERE source_record_lifecycle.state='current'`,
  ).run({
    id: record.id,
    source: record.kind,
    account: record.account_id,
    reason: evidence.reason,
    deletedAt: evidence.sourceDeletedAt,
    observedAt: evidence.observedAt,
  }).changes;
  // Its exact-message star stays, Only in Brief; a pending write to it ends Not synced, gone (message-stars D9).
  if (moved) retainedStarToLocal(db, record.id, evidence.observedAt);
}

/**
 * A source owner confirmed the account no longer reaches an imported record (complete-uat-ws05-search-drive D4,
 * REV-28: a Drive file it does not own): mark it Access lost with the evidence, keeping its retained versions and
 * current version pointer, and advance the epoch. Retrieval, Ask's tools and replay leave it out; citations and its
 * Content detail still show what Brief holds. Idempotent; never overrides Deleted from Brief or Deleted at source.
 */
export function markAccessLost(db: Db, record: SourceRecord, evidence: SourceDeletionEvidence): void {
  requireSource(db.inTransaction, 'source-lifecycle-transaction-required');
  stmt(
    db,
    `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,epoch,deletion_reason,source_deleted_at,observed_at,updated_at)
     VALUES(@id,@source,@account,'access-lost',1,@reason,@deletedAt,@observedAt,@observedAt)
     ON CONFLICT(record_id) DO UPDATE SET state='access-lost',epoch=epoch+1,deletion_reason=@reason,
       source_deleted_at=@deletedAt,observed_at=@observedAt,updated_at=@observedAt
     WHERE source_record_lifecycle.state='current'`,
  ).run({
    id: record.id,
    source: record.kind,
    account: record.account_id,
    reason: evidence.reason,
    deletedAt: evidence.sourceDeletedAt,
    observedAt: evidence.observedAt,
  });
}

/**
 * The source's own acquisition delivered a Deleted at source or Access lost record again
 * (a valid reappearance under that source's policy): it is current again and
 * the epoch advances. No-op for any other state; never undoes Delete from Brief.
 */
export function restoreSourceRecord(db: Db, recordId: string, now: number): void {
  requireSource(db.inTransaction, 'source-lifecycle-transaction-required');
  stmt(
    db,
    `UPDATE source_record_lifecycle SET state='current',epoch=epoch+1,deletion_reason=NULL,source_deleted_at=NULL,
       observed_at=NULL,updated_at=? WHERE record_id=? AND state IN ('deleted-at-source','access-lost')`,
  ).run(now, recordId);
}

/**
 * The Deleted at source lifecycle of each of `recordIds` that Brief retains (retain-deleted-source-records): Content
 * rows and details carry it so the reader can label retained history. "Retained" is `retainedDeletedSql`, the one
 * predicate Search, Ask and Content lists use: a deletion with no retained version (a record acquired before versions
 * existed) is not retained history anywhere. Bounded by the caller's page.
 */
export function deletedAtSourceStatuses(db: Db, recordIds: readonly string[]): Map<string, SourceLifecycleStatus> {
  const out = new Map<string, SourceLifecycleStatus>();
  if (!recordIds.length || !hasRetainedVersionStore(db)) return out;
  const read = stmt(
    db,
    `SELECT l.state,l.epoch,l.deletion_reason,l.source_deleted_at,l.observed_at FROM source_record_lifecycle l
     WHERE l.record_id=? AND ${retainedDeletedSql('l.record_id')}`,
  );
  for (const id of recordIds) {
    const row = read.get(id) as LifecycleRow | undefined;
    if (row)
      out.set(id, {
        state: row.state,
        epoch: row.epoch,
        reason: row.deletion_reason,
        sourceDeletedAt: row.source_deleted_at,
        observedAt: row.observed_at,
      });
  }
  return out;
}

/**
 * The record's Access lost lifecycle when Brief retains it (a current version exists), for its Content detail
 * (complete-uat-ws05-search-drive D5); undefined otherwise.
 */
export function accessLostStatus(db: Db, recordId: string): SourceLifecycleStatus | undefined {
  if (!hasRetainedVersionStore(db)) return undefined;
  const row = stmt(
    db,
    `SELECT state,epoch,deletion_reason,source_deleted_at,observed_at FROM source_record_lifecycle
     WHERE record_id=? AND state='access-lost' AND current_version_id IS NOT NULL`,
  ).get(recordId) as LifecycleRow | undefined;
  return row
    ? {
        state: row.state,
        epoch: row.epoch,
        reason: row.deletion_reason,
        sourceDeletedAt: row.source_deleted_at,
        observedAt: row.observed_at,
      }
    : undefined;
}

/**
 * How many of the account's records are retained Deleted at source (`retainedDeletedSql`), from the state index.
 * `shown`, when the source's Content list holds back some of its rows (Outlook's held folders), is the SQL over
 * `l.record_id` saying the list shows that record, so the count matches the list.
 */
export function deletedAtSourceCount(db: Db, accountId: string, shown?: string): number {
  if (!hasRetainedVersionStore(db)) return 0;
  return (
    stmt(
      db,
      `SELECT count(*) n FROM source_record_lifecycle l
       WHERE l.state='deleted-at-source' AND l.account_id=? AND ${retainedDeletedSql('l.record_id')}${shown ? ` AND ${shown}` : ''}`,
    ).get(accountId) as { n: number }
  ).n;
}

/**
 * Content may show the record (content-inspection "Source lists reflect stored data"): it is registry-live, or the
 * registry tombstoned it for a verified source deletion and Brief retains it Deleted at source. An account Delete's
 * or a purge's tombstone is never shown.
 */
export function isContentBrowsable(db: Db, record: SourceRecord): boolean {
  return (
    record.state === 'live' ||
    deletedAtSourceStatuses(db, [record.id]).has(record.id) ||
    // Access lost (complete-uat-ws05-search-drive D5): a citation's record link still opens what Brief holds.
    accessLostStatus(db, record.id) !== undefined
  );
}

const versionStores = new WeakMap<Db, boolean>();
/**
 * Whether this connection's profile has the retained-version store (migration
 * 079). Every profile `open()` returns does: it migrates to the latest schema
 * before anything writes. Only historical migration tests seed a profile held
 * below 079 (`openAt`) through current ingestion; there, retention has nowhere
 * to write and ingestion keeps only its registry semantics. Checked once per
 * connection.
 */
export function hasRetainedVersionStore(db: Db): boolean {
  let known = versionStores.get(db);
  if (known === undefined) {
    known =
      stmt(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_record_lifecycle'").get() !== undefined;
    versionStores.set(db, known);
  }
  return known;
}
