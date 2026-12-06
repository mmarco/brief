/**
 * The stored-mail normalization sweep (native-email-rendering D10). Ingestion normalizes a record again only when a
 * source delivers it again, so a NORMALIZATION_VERSION change (hidden email content dropped from the sanitized text)
 * would reach old mail never. This owner re-runs the normalizer over the HTML Brief already holds, in the backfill
 * worker, one page (one IMMEDIATE transaction, at most 50 records) per request, resuming from durable progress
 * (`source_renormalization_progress`, migration 089), the way sourceVersionBackfill does.
 *
 * Per record, under the same fences as the version backfill (Delete from Brief accepted, account in deletion: nothing
 * written), and in its own savepoint:
 *
 *   unchanged text  the registry row is stamped with the current version only, so no revision, version or projection
 *   changed text    a new revision with the new payload hash, the typed row rewritten through the source's repository,
 *                   a `normalized` retained version (a saved Ask copy refers to its own immutable version and keeps
 *                   the text it was sent), and projection work so Search, Ask and Contacts re-read it.
 *
 * Nothing here reaches a source or downloads anything.
 */
import type { Db } from '../index';
import { stmt } from '../statements';
import { SourceContractError, type SourceKind } from '../../source/contract';
import { canonical, fingerprint } from '../../source/fingerprint';
import { sourceLifecycleMark } from '../../source/sourceDeletion';
import { normalizeContent, NORMALIZATION_VERSION } from '../../shared/node/contentNormalization';
import type { PurgePageResult } from '../../shared/web/sourceLifecycle';
import { getSourceConnection } from './sourceAccounts';
import { enqueueProjection } from './sourceProjection';
import { hasRetainedVersionStore, isRecordPurged } from './sourceLifecycle';
import { putSourceRecord, type SourceRecord } from './sourceRecords';
import type { SourceRepositories } from './sourceRepository';
import { captureSourceVersion } from './sourceVersions';

/** At most this many records per page (one transaction), like every purge and migration page. */
export const RENORMALIZE_PAGE_LIMIT = 50;

/** The sources whose stored body can be HTML: the hidden-content rule changes only their sanitized text. */
const MAIL_KINDS: readonly SourceKind[] = ['gmail', 'apple-mail', 'outlook-mail'];

interface Progress {
  version: number;
  cursor: string;
  done: number;
}

const hasProgressStore = (db: Db): boolean =>
  stmt(db, "SELECT 1 FROM sqlite_master WHERE type='table' AND name='source_renormalization_progress'").get() !==
  undefined;

/** The walk's progress for the current version; a walk for an older version starts again from the beginning. */
function progress(db: Db): Progress {
  const row = stmt(db, 'SELECT version,cursor,done FROM source_renormalization_progress WHERE id=1').get() as
    Progress | undefined;
  return row && row.version === NORMALIZATION_VERSION ? row : { version: NORMALIZATION_VERSION, cursor: '', done: 0 };
}

/** Whether every held mail record is at the current normalization version. */
export function sourceRenormalizationDone(db: Db): boolean {
  return !hasProgressStore(db) || progress(db).done === 1;
}

/** One record; whether its sanitized text changed. False for a record the fences or its state leave alone. */
function renormalize(db: Db, repositories: SourceRepositories, record: SourceRecord, now: number): boolean {
  if (record.state !== 'live' || record.normalization_version >= NORMALIZATION_VERSION) return false;
  if (isRecordPurged(db, record.id)) return false;
  // An account being deleted is the account purge's: nothing is written for it.
  if (stmt(db, "SELECT 1 FROM source_connections WHERE account_id=? AND phase='deleting'").get(record.account_id))
    return false;
  const repository = repositories[record.kind];
  if (!repository) return false;
  const held = repository.readStored(db, record);
  if (!held) return false;
  const normalized = normalizeContent(held.payload);
  if (canonical(normalized) === canonical(held.normalized)) {
    putSourceRecord(db, { ...record, normalization_version: NORMALIZATION_VERSION });
    return false;
  }
  const stored = { payload: held.payload, normalized };
  const next: SourceRecord = {
    ...record,
    revision: record.revision + 1,
    normalization_version: NORMALIZATION_VERSION,
    payload_hash: fingerprint(stored),
  };
  putSourceRecord(db, next);
  repository.write(db, next, stored);
  // A lifecycle mark held in place is a transition ingestion records, never content: no version for it here either.
  if (hasRetainedVersionStore(db) && !sourceLifecycleMark(held.payload))
    captureSourceVersion(db, next, stored, now, 'normalized');
  enqueueProjection(db, next, getSourceConnection(db, record.account_id).generation);
  return true;
}

/** The SQLite error code of a database failure, or null for any other error. */
function sqliteCode(error: unknown): string | null {
  return error instanceof Error && error.name === 'SqliteError' && 'code' in error && typeof error.code === 'string'
    ? error.code
    : null;
}

/**
 * One page of the sweep: up to `limit` (1–50) mail records below the current version, after the cursor, ordered by
 * the registry's TEXT id (which a VACUUM never renumbers), in one IMMEDIATE transaction with the progress row. A record
 * this build cannot read rolls back alone and stays at its old version and text. `done` is true once no record is left
 * (then a page changes nothing). Throws `invalid-renormalize-page-limit`.
 */
export function renormalizeStoredMailPage(
  db: Db,
  repositories: SourceRepositories,
  limit: number,
  now: number = Date.now(),
): PurgePageResult & { changed: number } {
  if (!Number.isInteger(limit) || limit < 1 || limit > RENORMALIZE_PAGE_LIMIT)
    throw new SourceContractError('invalid-renormalize-page-limit');
  if (!hasProgressStore(db)) return { processed: 0, done: true, changed: 0 };
  return db
    .transaction(() => {
      const state = progress(db);
      if (state.done === 1) return { processed: 0, done: true, changed: 0 };
      const rows = stmt(
        db,
        `SELECT id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state
         FROM source_records
         WHERE id>? AND kind IN (${MAIL_KINDS.map(() => '?').join(',')}) AND state='live' AND normalization_version<?
         ORDER BY id LIMIT ?`,
      ).all(state.cursor, ...MAIL_KINDS, NORMALIZATION_VERSION, limit) as SourceRecord[];
      let changed = 0;
      for (const row of rows) {
        try {
          if (db.transaction(() => renormalize(db, repositories, row, now))()) changed++;
        } catch (error) {
          const code = sqliteCode(error);
          if (code !== null && !code.startsWith('SQLITE_CONSTRAINT')) throw error;
          console.warn(
            `[renormalize] item skipped: ${code ?? (error instanceof SourceContractError ? error.code : 'item-unreadable')}`,
          );
        }
      }
      const done = rows.length < limit;
      stmt(
        db,
        `INSERT INTO source_renormalization_progress(id,version,cursor,processed,changed,done,updated_at)
         VALUES(1,@version,@cursor,@n,@changed,@done,@now)
         ON CONFLICT(id) DO UPDATE SET
           processed=CASE WHEN version=excluded.version THEN processed+excluded.processed ELSE excluded.processed END,
           changed=CASE WHEN version=excluded.version THEN changed+excluded.changed ELSE excluded.changed END,
           version=excluded.version,cursor=excluded.cursor,done=excluded.done,updated_at=excluded.updated_at`,
      ).run({
        version: NORMALIZATION_VERSION,
        cursor: rows.at(-1)?.id ?? state.cursor,
        n: rows.length,
        changed,
        done: done ? 1 : 0,
        now,
      });
      return { processed: rows.length, done, changed };
    })
    .immediate();
}
