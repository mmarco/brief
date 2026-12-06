/**
 * Source-owned immutable versions (retain-deleted-source-records, design
 * Decision 1). A version is the repository's typed StoredSource exactly as it
 * was acquired, stored as canonical JSON (src/source/fingerprint.ts) under a
 * codec version, and owned by the record ID (migration 079 explains why that is
 * not a foreign key). Versions are never rewritten; only the explicit local
 * purge owner removes them.
 *
 * Every function participates in the caller's transaction: capture belongs in
 * the same transaction that publishes the source write, so both commit or
 * neither does. Nothing here opens or commits a transaction.
 */
import { randomUUID } from 'node:crypto';
import { stmt } from '../statements';
import type { Db } from '../index';
import type { SourceRecord } from './sourceRecords';
import type { StoredSource } from './sourceRepository';
import { hasRetainedVersionStore, isRecordPurged, setCurrentSourceVersion } from './sourceLifecycle';
import type { NormalizedContent } from '../../shared/node/contentNormalization';
import { canonical, fingerprint } from '../../source/fingerprint';
import { requireSource, validatePayload } from '../../source/contract';
import type { SourceVersionRef } from '../../shared/web/sourceLifecycle';

/** The value_json encoding: canonical JSON of a StoredSource. */
export const SOURCE_VERSION_CODEC = 1;

export type RetainedSourceVersion = SourceVersionRef & { value: StoredSource; codecVersion: number };

/** How a captured version came to be: acquired content, or acquired content renormalized. */
export type CapturedProvenance = 'acquired' | 'normalized';

/** The error code of a capture attempted outside the caller's source transaction. */
export const SOURCE_VERSION_TRANSACTION_REQUIRED = 'source-version-transaction-required';

interface LatestVersion {
  id: string;
  seq: number;
  source_revision: number;
  content_digest: string;
}

/**
 * Retain `value` as the record's newest version and return its reference. An
 * identical delivery (the same content fingerprint as the newest version) adds
 * nothing and returns the newest version's reference. Refuses a record whose
 * Delete from Brief was accepted (`record-purged`), so late work cannot
 * recreate purged content, and refuses to run outside a transaction
 * (`source-version-transaction-required`): a version commits with the source
 * write it records, or not at all.
 *
 * `provenance` is 'normalized' when the acquired payload is unchanged and only
 * its normalization changed: a new representation, not a provider edit.
 */
export function captureSourceVersion(
  db: Db,
  record: SourceRecord,
  value: StoredSource,
  now: number = Date.now(),
  provenance: CapturedProvenance = 'acquired',
): SourceVersionRef {
  requireSource(db.inTransaction, SOURCE_VERSION_TRANSACTION_REQUIRED);
  requireSource(!isRecordPurged(db, record.id), 'record-purged');
  validatePayload(value.payload, record.kind);
  const digest = fingerprint(value);
  // The newest ACQUIRED version: an evidence-only version (no StoredSource, src/db/ask/sourceEvidence.ts) never
  // stands in for acquired content, so it is not the baseline an identical delivery is compared with.
  const latest = stmt(
    db,
    'SELECT id,seq,source_revision,content_digest FROM source_record_versions WHERE record_id=? AND value_json IS NOT NULL ORDER BY seq DESC LIMIT 1',
  ).get(record.id) as LatestVersion | undefined;
  if (latest?.content_digest === digest)
    return { recordId: record.id, versionId: latest.id, sourceRevision: latest.source_revision };
  const nextSeq = nextVersionSeq(db, record.id);
  const versionId = randomUUID();
  stmt(
    db,
    `INSERT INTO source_record_versions(id,record_id,account_id,source,native_key,seq,source_revision,provenance,codec_version,content_digest,value_json,captured_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    versionId,
    record.id,
    record.account_id,
    record.kind,
    record.native_key,
    nextSeq,
    record.revision,
    provenance,
    SOURCE_VERSION_CODEC,
    digest,
    canonical(value),
    now,
  );
  setCurrentSourceVersion(db, record, versionId, now);
  return { recordId: record.id, versionId, sourceRevision: record.revision };
}

/** The record's next version sequence number, over acquired and evidence-only versions alike. */
export function nextVersionSeq(db: Db, recordId: string): number {
  return (
    ((
      stmt(db, 'SELECT max(seq) seq FROM source_record_versions WHERE record_id=?').get(recordId) as {
        seq: number | null;
      }
    ).seq ?? 0) + 1
  );
}

/**
 * The retained acquired content a reference names, or null when the reference
 * does not match a retained version of that record and revision, the version
 * holds no acquired content (legacy evidence only), or the record's Delete from
 * Brief was accepted (access is denied before cleanup finishes).
 */
export function readSourceVersion(db: Db, ref: SourceVersionRef): RetainedSourceVersion | null {
  const row = stmt(
    db,
    `SELECT v.codec_version,v.value_json,l.state FROM source_record_versions v
     LEFT JOIN source_record_lifecycle l ON l.record_id=v.record_id
     WHERE v.id=? AND v.record_id=? AND v.source_revision=?`,
  ).get(ref.versionId, ref.recordId, ref.sourceRevision) as
    { codec_version: number; value_json: string | null; state: string | null } | undefined;
  if (!row || row.value_json === null || row.state === 'deleted-from-brief') return null;
  requireSource(row.codec_version === SOURCE_VERSION_CODEC, 'unknown-source-version-codec');
  return {
    recordId: ref.recordId,
    versionId: ref.versionId,
    sourceRevision: ref.sourceRevision,
    value: JSON.parse(row.value_json) as StoredSource,
    codecVersion: row.codec_version,
  };
}

/**
 * The record's current retained version: the last acquired content, which a
 * Deleted at source record keeps. Null when nothing is retained or the record's
 * Delete from Brief was accepted.
 */
export function getCurrentSourceVersion(db: Db, recordId: string): SourceVersionRef | null {
  const row = stmt(
    db,
    `SELECT v.id,v.source_revision FROM source_record_lifecycle l
     JOIN source_record_versions v ON v.id=l.current_version_id
     WHERE l.record_id=? AND l.state<>'deleted-from-brief'`,
  ).get(recordId) as { id: string; source_revision: number } | undefined;
  return row ? { recordId, versionId: row.id, sourceRevision: row.source_revision } : null;
}

/**
 * The last acquired content of each record retained Deleted at source, by record ID (bounded by the caller's page).
 * A record deleted before retained versions existed, one Deleted from Brief and a current record have none, so a
 * reader shows retained text only where Brief truly kept it.
 */
export function retainedDeletedContent(db: Db, recordIds: readonly string[]): Map<string, NormalizedContent> {
  const out = new Map<string, NormalizedContent>();
  if (!recordIds.length || !hasRetainedVersionStore(db)) return out;
  // One read for the page: each retained record's current version, and only its normalized content (SQLite extracts
  // it, so the acquired payload beside it is never parsed here).
  const rows = stmt(
    db,
    `SELECT l.record_id id,v.codec_version codec,json_extract(v.value_json,'$.normalized') normalized
     FROM source_record_lifecycle l JOIN source_record_versions v ON v.id=l.current_version_id AND v.record_id=l.record_id
     WHERE l.record_id IN (SELECT value FROM json_each(?)) AND l.state='deleted-at-source' AND v.value_json IS NOT NULL`,
  ).all(JSON.stringify(recordIds)) as Array<{ id: string; codec: number; normalized: string | null }>;
  for (const row of rows) {
    requireSource(row.codec === SOURCE_VERSION_CODEC, 'unknown-source-version-codec');
    if (row.normalized !== null) out.set(row.id, JSON.parse(row.normalized) as NormalizedContent);
  }
  return out;
}

export { hasRetainedVersionStore };
