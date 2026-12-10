/**
 * Mechanics the eight source repositories share (task 12.3). Semantics stay per
 * source: what a record stores, what counts as the same attachment, when a
 * series is collected and who may activate an account are the caller's.
 *
 * Every helper is a pure function over a `Db` and joins the caller's
 * transaction; none opens one. SQL is built only from constant table and
 * column names (a row object's own keys, validated below), never from data,
 * and each distinct text is prepared once per connection through `stmt()`.
 */
import { requireNoRetentionConflict } from './sourceRetentionOperations';
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import { stmt } from '../statements';
import { forgetEmailRecords } from '../email-original/emailOriginal';
import { removeCachedPriorityRowSummariesOfRecord } from '../inbox/priorityRowSummaryRemoval';
import {
  ensureSourceAccount,
  getSourceConnection,
  setSourceEnabled,
  type SourceAccount,
  type SourceConnection,
} from './sourceAccounts';
import { putSourceRecord, type SourceRecord } from './sourceRecords';
import { enqueueProjection } from './sourceProjection';
import { captureSourceVersion, hasRetainedVersionStore } from './sourceVersions';
import { isRecordPurged, markAccessLost, retainSourceDeletion } from './sourceLifecycle';
import {
  adoptRetainedAttachmentCopy,
  cancelSourceDeletedFiles,
  retainReplacedAttachmentCopy,
} from './sourceRecordFiles';
import type { SourceDeletionEvidence } from '../../shared/web/sourceLifecycle';
import { requireSource, SourceContractError, type SnapshotScope, type SourceKind } from '../../source/contract';
import type { RetainedState, SourceRepository } from './sourceRepository';
export type { RetainedState } from './sourceRepository';
import type { NormalizedContent } from '../../shared/node/contentNormalization';

type Row = Record<string, unknown>;
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
/** Built SQL per shape, so a row's keys are checked once, not on every write. */
const built = new Map<string, string>();
function sqlFor(shape: string, names: readonly string[], build: () => string): string {
  const cacheKey = JSON.stringify([shape, names]);
  let sql = built.get(cacheKey);
  if (sql === undefined) {
    for (const name of names) requireSource(IDENTIFIER.test(name), 'invalid-sql-identifier');
    sql = build();
    built.set(cacheKey, sql);
  }
  return sql;
}

/**
 * `INSERT … ON CONFLICT(record_id) DO UPDATE` from a row object: every column
 * the row names is written, and on conflict every column but `record_id` and
 * those in `insertOnly` is replaced by the new value.
 */
export function upsertColumns(db: Db, table: string, row: object, insertOnly: readonly string[] = []): void {
  const columns = Object.keys(row);
  const sql = sqlFor(`upsert:${table}:${insertOnly.join(',')}`, [table, ...columns, ...insertOnly], () => {
    const kept = new Set(['record_id', ...insertOnly]);
    return `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map((c) => '@' + c).join(',')})
   ON CONFLICT(record_id) DO UPDATE SET ${columns
     .filter((c) => !kept.has(c))
     .map((c) => `${c}=excluded.${c}`)
     .join(',')}`;
  });
  stmt(db, sql).run(row);
}
/** A plain `INSERT` from a row object. */
function insertColumns(db: Db, table: string, row: object): void {
  const columns = Object.keys(row);
  const sql = sqlFor(
    `insert:${table}`,
    [table, ...columns],
    () => `INSERT INTO ${table}(${columns.join(',')}) VALUES(${columns.map((c) => '@' + c).join(',')})`,
  );
  stmt(db, sql).run(row);
}

/** The four `normalized_*` columns every source table carries. */
export interface NormalizedColumns {
  normalized_title: string | null;
  normalized_body: string;
  normalized_preview: string;
  normalized_status: NormalizedContent['bodyStatus'];
}
export function normalizedColumns(n: NormalizedContent): NormalizedColumns {
  return {
    normalized_title: n.title,
    normalized_body: n.body,
    normalized_preview: n.preview,
    normalized_status: n.bodyStatus,
  };
}
export function readNormalized(row: NormalizedColumns): NormalizedContent {
  return {
    title: row.normalized_title,
    body: row.normalized_body,
    preview: row.normalized_preview,
    bodyStatus: row.normalized_status,
  };
}

/**
 * A repository's `enumerateScope` over `source_records r JOIN <table>`: the
 * account's live records in id order after `after`, and for a time scope only
 * those whose `timestamp` falls in `[start, end)`. The caller validates the
 * scope kinds its source supports.
 */
export function enumerateScopeByTable(
  db: Db,
  table: string,
  account: string,
  scope: SnapshotScope,
  after: string,
  limit: number,
): SourceRecord[] {
  const time = scope.kind === 'time';
  const sql = sqlFor(
    `enumerate:${time ? 'time' : 'account'}`,
    [table],
    () => `SELECT r.* FROM source_records r JOIN ${table} t ON t.record_id=r.id
   WHERE r.account_id=? AND r.state='live' AND r.id>? ${time ? 'AND t.timestamp>=? AND t.timestamp<?' : ''}
   ORDER BY r.id LIMIT ?`,
  );
  return stmt(db, sql).all(
    account,
    after,
    ...(scope.kind === 'time' ? [scope.start, scope.end] : []),
    limit,
  ) as SourceRecord[];
}

/**
 * One source's attachment rows and their file jobs. An attachment is found
 * again by its key within the record; a changed fingerprint replaces the row
 * and starts a new job under the account's current generation, and an
 * attachment no longer delivered is removed. Removed rows queue their files
 * for cleanup first (the cleanup tables have no parent FK).
 */
export interface AttachmentTables<A, R extends { id: string; fingerprint: string }> {
  table: string;
  jobTable: string;
  rows(db: Db, recordId: string): R[];
  rowKey(row: R): string;
  key(attachment: A): string;
  fingerprint(attachment: A): string;
  /** The attachment's columns between `record_id` and `fingerprint`. */
  columns(attachment: A, ordinal: number): Row;
  /** Job columns between `generation` and `updated_at`, if the source has any. */
  job?(attachment: A): Row;
  /** The same file delivered again; without this hook nothing is written. */
  unchanged?(db: Db, row: R, attachment: A, ordinal: number): void;
  queueRemoval(db: Db, attachmentId: string): void;
}
export function writeAttachments<A, R extends { id: string; fingerprint: string }>(
  db: Db,
  tables: AttachmentTables<A, R>,
  record: SourceRecord,
  attachments: readonly A[],
): void {
  const existing = new Map(tables.rows(db, record.id).map((row) => [tables.rowKey(row), row]));
  const generation = getSourceConnection(db, record.account_id).generation;
  const remove = stmt(
    db,
    sqlFor('delete-attachment', [tables.table], () => `DELETE FROM ${tables.table} WHERE id=?`),
  );
  attachments.forEach((a, ordinal) => {
    const key = tables.key(a);
    const old = existing.get(key);
    existing.delete(key);
    const hash = tables.fingerprint(a);
    if (old?.fingerprint === hash) {
      tables.unchanged?.(db, old, a, ordinal);
      return;
    }
    const id =
      old?.id ??
      createHash('sha256')
        .update(JSON.stringify([record.id, key]))
        .digest('hex');
    const priorIntent = old
      ? (stmt(db, `SELECT state,requested_at,error_code FROM ${tables.jobTable} WHERE attachment_id=?`).get(id) as
          { state: string; requested_at: number | null; error_code: string | null } | undefined)
      : undefined;
    if (old) {
      // An older retained version still owns the replaced copy (attachment ownership by version): keep it.
      if (!retainReplacedAttachmentCopy(db, record.kind, record.id, id, Date.now())) tables.queueRemoval(db, id);
      remove.run(id);
    }
    insertColumns(db, tables.table, { id, record_id: record.id, ...tables.columns(a, ordinal), fingerprint: hash });
    const nextJob = tables.job?.(a) ?? {};
    const eligible = nextJob.state === undefined || nextJob.state === 'pending' || nextJob.state === 'on-demand';
    if (priorIntent && eligible) {
      if (priorIntent.state === 'cancelled') nextJob.state = 'cancelled';
      else if (priorIntent.state === 'on-demand' && priorIntent.error_code) {
        nextJob.state = 'on-demand';
        nextJob.error_code = priorIntent.error_code;
      } else if (priorIntent.requested_at !== null) {
        nextJob.state = 'pending';
        nextJob.requested_at = priorIntent.requested_at;
      }
    }
    insertColumns(db, tables.jobTable, {
      attachment_id: id,
      account_id: record.account_id,
      fingerprint: hash,
      generation,
      ...nextJob,
      updated_at: Date.now(),
    });
    // The same bytes an older version still owns come back (replaced, or dropped and returned): adopt that copy.
    adoptRetainedAttachmentCopy(db, record.kind, id, hash, Date.now());
  });
  for (const old of existing.values()) {
    if (!retainReplacedAttachmentCopy(db, record.kind, record.id, old.id, Date.now())) tables.queueRemoval(db, old.id);
    remove.run(old.id);
  }
}

/** A series' recurrence lines, or why they are missing (both calendar sources). */
export type CalendarSeriesValue =
  { state: 'fetched'; recurrence: string[]; updatedAt: number | null } | { state: 'unavailable' };
/**
 * A calendar source's series table, shared by its occurrences and keyed by
 * `scope` columns plus `series_id` (Apple: the account; Google: the account and
 * the calendar). Fetched lines replace older or unavailable ones; unavailable
 * never erases fetched lines; a series goes with its last occurrence.
 */
export interface CalendarSeries {
  write(db: Db, scope: readonly string[], seriesId: string, series: CalendarSeriesValue): void;
  collect(db: Db, scope: readonly string[], seriesId: string | null): void;
  read(db: Db, scope: readonly string[], seriesId: string): CalendarSeriesValue;
}
export function calendarSeries(table: string, eventsTable: string, scope: readonly string[]): CalendarSeries {
  for (const name of [table, eventsTable, ...scope]) requireSource(IDENTIFIER.test(name), 'invalid-sql-identifier');
  const keys = [...scope, 'series_id'];
  const where = keys.map((c) => `${c}=?`).join(' AND ');
  const marks = keys.map(() => '?').join(',');
  const unavailable = `INSERT OR IGNORE INTO ${table}(${keys.join(',')},state) VALUES(${marks},'unavailable')`;
  const fetched = `INSERT INTO ${table}(${keys.join(',')},state,recurrence_json,series_updated_at) VALUES(${marks},'fetched',?,?)
   ON CONFLICT(${keys.join(',')}) DO UPDATE SET state='fetched',recurrence_json=excluded.recurrence_json,series_updated_at=excluded.series_updated_at
   WHERE ${table}.state='unavailable' OR ${table}.series_updated_at IS NULL
    OR excluded.series_updated_at IS NULL OR excluded.series_updated_at>=${table}.series_updated_at`;
  const collect = `DELETE FROM ${table} WHERE ${where}
   AND NOT EXISTS (SELECT 1 FROM ${eventsTable} WHERE ${where})`;
  const read = `SELECT state,recurrence_json,series_updated_at FROM ${table} WHERE ${where}`;
  const values = (prefix: readonly string[], seriesId: string): string[] => {
    requireSource(prefix.length === scope.length, 'invalid-series-scope');
    return [...prefix, seriesId];
  };
  return {
    write(db, prefix, seriesId, series) {
      if (series.state === 'unavailable') {
        stmt(db, unavailable).run(...values(prefix, seriesId));
        return;
      }
      stmt(db, fetched).run(...values(prefix, seriesId), JSON.stringify(series.recurrence), series.updatedAt);
    },
    collect(db, prefix, seriesId) {
      if (seriesId === null) return;
      const key = values(prefix, seriesId);
      stmt(db, collect).run(...key, ...key);
    },
    read(db, prefix, seriesId) {
      const row = stmt(db, read).get(...values(prefix, seriesId)) as
        { state: 'fetched' | 'unavailable'; recurrence_json: string; series_updated_at: number | null } | undefined;
      requireSource(row, 'source-registry-inconsistent');
      return row.state === 'unavailable'
        ? { state: 'unavailable' }
        : {
            state: 'fetched',
            recurrence: JSON.parse(row.recurrence_json) as string[],
            updatedAt: row.series_updated_at,
          };
    },
  };
}

/**
 * Enable one account of a source whose accounts run side by side (each Google
 * account, add-multiple-google-accounts): unlike activateSingleAccount, no
 * other account is touched. Refused while a Disconnect of this account (for
 * Google: of this Google account) is pending, or while the account's own
 * deletion is pending, with the source's error code (or the error `refuse`
 * throws).
 */
export function activateAccount(
  db: Db,
  source: SourceKind,
  key: string,
  label: string | null,
  refuse: string | (() => never),
): { account: SourceAccount; connection: SourceConnection } {
  requireNoRetentionConflict(db, source, undefined, key);
  const account = ensureSourceAccount(db, source, key, label);
  const current = getSourceConnection(db, account.id);
  if (current.phase === 'deleting') {
    if (typeof refuse === 'string') throw new SourceContractError(refuse);
    refuse();
  }
  return { account, connection: current.enabled ? current : setSourceEnabled(db, account.id, true) };
}

/**
 * Enable the one account of a source that holds a single connection at a
 * time (one Messages store): every other enabled
 * account of the source is disabled first, keeping its records. Refused while
 * the account's own deletion is pending, with the source's error code (or the
 * error `refuse` throws).
 */
export function activateSingleAccount(
  db: Db,
  source: SourceKind,
  key: string,
  label: string | null,
  refuse: string | (() => never),
): { account: SourceAccount; connection: SourceConnection } {
  requireNoRetentionConflict(db, source);
  const accounts = stmt(db, 'SELECT * FROM source_accounts WHERE source=? ORDER BY account_key').all(
    source,
  ) as SourceAccount[];
  for (const other of accounts)
    if (getSourceConnection(db, other.id).enabled && other.account_key !== key) setSourceEnabled(db, other.id, false);
  const account = ensureSourceAccount(db, source, key, label);
  const current = getSourceConnection(db, account.id);
  if (current.phase === 'deleting') {
    if (typeof refuse === 'string') throw new SourceContractError(refuse);
    refuse();
  }
  return { account, connection: current.enabled ? current : setSourceEnabled(db, account.id, true) };
}

/**
 * Local deletion (account Delete): remove records from their repository and
 * leave registry tombstones. The record keeps its opaque id and native key
 * (never text) at the next revision, and the deletion is queued for every
 * projection under `generation`. A source's own deletion never comes here:
 * it is retained (`retainSourceDeletedRecords`).
 */
export function tombstoneRecords(
  db: Db,
  repository: SourceRepository,
  records: readonly SourceRecord[],
  generation: number,
): void {
  for (const record of records) {
    repository.remove(db, record);
    removeCachedPriorityRowSummariesOfRecord(db, record.id);
    const removed = {
      ...record,
      state: 'deleted' as const,
      revision: record.revision + 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 0,
    };
    putSourceRecord(db, removed);
    enqueueProjection(db, removed, generation);
  }
  // The email original view's last opens and image uses go with them (native-email-rendering D8).
  forgetEmailRecords(
    db,
    records.map((r) => r.id),
  );
}

/**
 * A source's own authoritative deletion (an explicit delete, or an authoritative
 * snapshot that no longer holds the record): retain, never remove. The content
 * the repository holds is captured as a version first (a record acquired before
 * this upgrade has none yet), the repository keeps its typed storage and owned
 * files, the registry tombstones the record exactly as active consumers expect
 * (next revision, `deleted`, projection queued), and the lifecycle marks it
 * Deleted at source with the evidence. Its waiting, failed and in-flight file
 * transfers are cancelled (a held copy stays): nothing missing is acquired after
 * the deletion. Only local purge calls `repository.remove`. A record whose
 * Delete from Brief was accepted is left alone: local purge wins.
 */
export function retainSourceDeletedRecords(
  db: Db,
  repository: SourceRepository,
  records: readonly SourceRecord[],
  generation: number,
  evidence: SourceDeletionEvidence,
  state: RetainedState = 'deleted-at-source',
): void {
  const retains = hasRetainedVersionStore(db);
  for (const record of records) {
    if (record.state === 'deleted' || (retains && isRecordPurged(db, record.id))) continue;
    const held = retains ? repository.readStored(db, record) : undefined;
    if (held) captureSourceVersion(db, record, held, evidence.observedAt);
    const deleted = {
      ...record,
      state: 'deleted' as const,
      revision: record.revision + 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 0,
    };
    putSourceRecord(db, deleted);
    enqueueProjection(db, deleted, generation);
    if (retains) {
      if (state === 'access-lost') markAccessLost(db, deleted, evidence);
      else retainSourceDeletion(db, deleted, evidence);
      // Deleted at source never acquires a missing file: what waits, failed or is in flight is cancelled.
      cancelSourceDeletedFiles(db, record.kind, record.id, evidence.observedAt);
    }
  }
}
