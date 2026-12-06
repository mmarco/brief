import { stmt } from '../statements';
import type { Db } from '../index';
import type { SourceKind } from '../../source/contract';
export interface SourceRecord {
  id: string;
  account_id: string;
  native_key: string;
  kind: SourceKind;
  revision: number;
  input_hash: string;
  normalization_version: number;
  payload_hash: string;
  state: 'live' | 'deleted';
}
export function getSourceRecord(db: Db, id: string): SourceRecord | undefined {
  return stmt(db, 'SELECT * FROM source_records WHERE id=?').get(id) as SourceRecord | undefined;
}
export function liveSourceRecordCount(db: Db, accountId: string): number {
  return (
    db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(accountId) as {
      n: number;
    }
  ).n;
}
export function liveGoogleDriveRecordId(db: Db, accountId: string, nativeKey: string): string | undefined {
  return (
    db
      .prepare(
        "SELECT id FROM source_records WHERE account_id=? AND kind='google-drive' AND native_key=? AND state='live'",
      )
      .get(accountId, nativeKey) as { id: string } | undefined
  )?.id;
}
export function onlineGoogleDriveRecordId(db: Db, accountId: string, nativeKey: string): string | undefined {
  return (
    db
      .prepare(
        "SELECT r.id FROM source_records r WHERE r.account_id=? AND r.kind='google-drive' AND r.native_key=? AND r.state='live'",
      )
      .get(accountId, nativeKey) as { id: string } | undefined
  )?.id;
}
export function readSourceRecords(db: Db, accountId: string, keys: readonly string[]): Map<string, SourceRecord> {
  const result = new Map<string, SourceRecord>();
  for (let i = 0; i < keys.length; i += 400) {
    const part = keys.slice(i, i + 400);
    const rows = stmt(
      db,
      `SELECT * FROM source_records WHERE account_id=? AND native_key IN (${part.map(() => '?').join(',')})`,
    ).all(accountId, ...part) as SourceRecord[];
    for (const row of rows) result.set(row.native_key, row);
  }
  return result;
}
export function putSourceRecord(db: Db, record: SourceRecord): void {
  stmt(
    db,
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state) VALUES(@id,@account_id,@native_key,@kind,@revision,@input_hash,@normalization_version,@payload_hash,@state) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,input_hash=excluded.input_hash,normalization_version=excluded.normalization_version,payload_hash=excluded.payload_hash,state=excluded.state`,
  ).run(record);
}

/**
 * One source's accounts and, per account, a signature that changes when one of
 * its records is added, edited or deleted. Each account's records are read
 * through the (account_id, native_key) index, so the cost is that source's
 * records, never every source record (task 14.8).
 */
export const SOURCE_RECORD_SIGNATURES_SQL = `SELECT a.id accountId,
   (SELECT count(*)||':'||COALESCE(sum(r.revision),0)||':'||COALESCE(sum(r.state='deleted'),0) FROM source_records r WHERE r.account_id=a.id) signature
   FROM source_accounts a WHERE a.source=?`;
export function sourceRecordSignatures(db: Db, kind: SourceKind): Map<string, string> {
  const rows = stmt(db, SOURCE_RECORD_SIGNATURES_SQL).all(kind) as Array<{ accountId: string; signature: string }>;
  return new Map(rows.map((row) => [row.accountId, row.signature]));
}
/** The accounts whose signature differs, including accounts that appeared. */
export function changedAccounts(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return [...after]
    .filter(([accountId, signature]) => before.get(accountId) !== signature)
    .map(([accountId]) => accountId);
}

/**
 * Why a reader asks whether a record is eligible (retain-deleted-source-records, design Decision 3):
 * - `active`: current activity. Registry-live, source-current records only: Inbox, Unread, Threads, Today, Contact
 *   recognition, cards, groups and every other view of what is current at the source.
 * - `retrieval`: discovery. Search, Ask's record tools and the search index: the current records `active` admits, plus
 *   records retained after a verified source deletion (Deleted at source), which keep their last acquired version.
 * Both refuse a pending-deletion or disconnecting account and a source's own exclusions (an excluded Obsidian note, an Outlook message in a folder Brief does not hold, a WhatsApp tombstone
 * with nothing retained). Retention never bypasses those: only the source's verified deletion makes a record Deleted
 * at source. `retrieval` also refuses a record whose Delete from Brief was accepted, before any cleanup; `active` reads
 * the registry, which local purge tombstones in its accepting transaction (Task 4's owner).
 */
export type EligibilityPurpose = 'active' | 'retrieval';

/**
 * SQL: the record id `${id}` is Deleted at source with acquired content retained (its lifecycle names a version).
 * The ONE spelling of "retained historical record" for every eligibility predicate (here and sourceEligibleSql);
 * migration 079's lifecycle primary key answers it.
 */
export function retainedDeletedSql(id: string): string {
  return `EXISTS(SELECT 1 FROM source_record_lifecycle sl WHERE sl.record_id=${id} AND sl.state='deleted-at-source' AND sl.current_version_id IS NOT NULL)`;
}

/**
 * SQL: the typed row `alias` (with a `record_id` column) belongs to a record shown for `purpose`. A source's own
 * deletion keeps the typed rows of the record it tombstones in the registry (retain-deleted-source-records), so:
 * - `active`: registry-live records only, as when deletion removed those rows (Inbox, current counts).
 * - `retrieval`: those, and records retained Deleted at source (Content browsing of retained history). Rows the
 *   registry tombstoned for any other reason (an account Delete, a purge) stay hidden.
 * `account` is the SQL for the row's account id (a parameter, so the subquery is computed once) and migration 070's
 * partial `source_records_deleted` index answers it. Two invariants make it equal to a per-row registry lookup:
 * - A row's `account_id` is its record's `account_id`. No composite foreign key says so; the source repository
 *   writes both from one record (`putSourceRecord` and the source's payload write), and nothing updates either.
 * - A row has a record id. `record_id` is a nullable key of a rowid table, and `NULL NOT IN (empty list)` is true,
 *   so `record_id IS NOT NULL` is spelled out (and the list's own `id IS NOT NULL`); record_id is in every covering
 *   index, so plans stay index-only (hotReadPlans.test.ts).
 */
export function currentRecordSql(alias: string, account: string, purpose: EligibilityPurpose): string {
  const retained = purpose === 'retrieval' ? ` AND NOT ${retainedDeletedSql('source_records.id')}` : '';
  return `${alias}.record_id IS NOT NULL AND ${alias}.record_id NOT IN (SELECT id FROM source_records WHERE account_id=${account} AND state='deleted' AND id IS NOT NULL${retained})`;
}
