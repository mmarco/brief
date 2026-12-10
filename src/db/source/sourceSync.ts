import { stmt } from '../statements';
import type { Db } from '../index';
import { getSourceConnection } from './sourceAccounts';
import { canonical } from '../../source/fingerprint';
import {
  requireSource,
  type SourceEnvelope,
  type CommittedAcknowledgment,
  type JsonValue,
  type SnapshotScope,
  type PublicationPolicy,
} from '../../source/contract';
export interface SnapshotRun {
  id: string;
  account_id: string;
  operation_id: string;
  generation: number;
  scope_json: string;
  policy: PublicationPolicy;
  status: 'active' | 'completed' | 'abandoned';
  page_digests_json: string;
}
export function checkOperation(db: Db, e: SourceEnvelope): void {
  const c = getSourceConnection(db, e.accountId);
  requireSource(c.enabled && c.phase === 'idle', 'disabled-account');
  requireSource(c.generation === e.generation && c.ingestion_generation === e.generation, 'stale-generation');
  requireSource(
    c.ingestion_operation_id === e.ingestionOperationId &&
      c.stream_id === e.streamId &&
      c.ingestion_status !== 'abandoned',
    'stale-operation',
  );
}
export function replayReceipt(db: Db, e: SourceEnvelope, digest: string): CommittedAcknowledgment | undefined {
  checkOperation(db, e);
  const row = stmt(
    db,
    'SELECT digest,sequence,result_json FROM source_batch_receipts WHERE account_id=? AND operation_id=? AND batch_id=?',
  ).get(e.accountId, e.ingestionOperationId, e.batchId) as
    | {
        digest: string;
        sequence: number;
        result_json: string;
      }
    | undefined;
  if (!row) return;
  requireSource(row.digest === digest && row.sequence === e.sequence, 'conflicting-replay');
  return JSON.parse(row.result_json) as CommittedAcknowledgment;
}
export function checkNext(db: Db, e: SourceEnvelope, sequence = e.sequence): void {
  checkOperation(db, e);
  const c = getSourceConnection(db, e.accountId);
  requireSource(c.ingestion_status === 'active', 'completed-operation');
  requireSource(sequence === c.last_sequence + 1, 'out-of-order');
}
export function commitReceipt(db: Db, e: SourceEnvelope, digest: string, terminal: boolean): CommittedAcknowledgment {
  const result: CommittedAcknowledgment = {
    state: 'committed',
    batchId: e.batchId,
    sequence: e.sequence,
    checkpoint: e.checkpoint,
  };
  stmt(
    db,
    'INSERT INTO source_checkpoints VALUES(?,?,?) ON CONFLICT(account_id,stream_id) DO UPDATE SET checkpoint_json=excluded.checkpoint_json',
  ).run(e.accountId, e.streamId, canonical(e.checkpoint));
  stmt(db, 'INSERT INTO source_batch_receipts VALUES(?,?,?,?,?,?)').run(
    e.accountId,
    e.ingestionOperationId,
    e.batchId,
    digest,
    e.sequence,
    canonical(result),
  );
  stmt(db, 'UPDATE source_connections SET last_sequence=?,ingestion_status=? WHERE account_id=?').run(
    e.sequence,
    terminal ? 'completed' : 'active',
    e.accountId,
  );
  return result;
}
/**
 * For each Db: true when `source_connections` has the `last_committed_at` column of migration 107. Only a found
 * column is kept: a test can apply the later migrations to the same handle, and then the next call sees the column.
 */
const commitMarkColumn = new WeakMap<Db, boolean>();
function hasCommitMarkColumn(db: Db): boolean {
  if (commitMarkColumn.get(db)) return true;
  const columns = db.prepare('PRAGMA table_info(source_connections)').all() as Array<{ name: string }>;
  const has = columns.some((c) => c.name === 'last_committed_at');
  if (has) commitMarkColumn.set(db, true);
  return has;
}
/**
 * Records that a page of the account was committed at `at` (make-source-imports-resilient D10). The caller runs it in
 * the transaction of the page. `last_sequence` cannot serve: each operation resets it. A profile from before migration
 * 107 has no column for the mark. Only a test holds a profile at such a migration; there the call does nothing.
 */
export function markSourceCommitted(db: Db, accountId: string, at: number): void {
  if (!hasCommitMarkColumn(db)) return;
  stmt(db, 'UPDATE source_connections SET last_committed_at=? WHERE account_id=?').run(at, accountId);
}
export function sourceCheckpoint(db: Db, accountId: string, streamId: string): JsonValue {
  const row = stmt(db, 'SELECT checkpoint_json FROM source_checkpoints WHERE account_id=? AND stream_id=?').get(
    accountId,
    streamId,
  ) as
    | {
        checkpoint_json: string;
      }
    | undefined;
  return row ? (JSON.parse(row.checkpoint_json) as JsonValue) : null;
}
export function getSnapshot(db: Db, id: string): SnapshotRun | undefined {
  return stmt(db, 'SELECT * FROM source_snapshot_runs WHERE id=?').get(id) as SnapshotRun | undefined;
}
export function checkSnapshot(
  db: Db,
  e: SourceEnvelope & {
    snapshotId: string;
  },
  scope?: SnapshotScope,
): SnapshotRun {
  const run = getSnapshot(db, e.snapshotId);
  requireSource(
    run &&
      run.account_id === e.accountId &&
      run.operation_id === e.ingestionOperationId &&
      run.generation === e.generation &&
      run.status === 'active',
    'invalid-snapshot',
  );
  if (scope) requireSource(run.scope_json === canonical(scope), 'scope-mismatch');
  return run;
}
/** Only fenced receipts are removed; current terminal receipts remain replayable. */
export function compactSourceProgress(db: Db, accountId: string): void {
  db.transaction(() => {
    const c = getSourceConnection(db, accountId);
    stmt(
      db,
      `DELETE FROM source_batch_receipts WHERE account_id=? AND (operation_id<>COALESCE(?,'') OR ?='abandoned' OR ?<>?)`,
    ).run(accountId, c.ingestion_operation_id, c.ingestion_status, c.generation, c.ingestion_generation);
    stmt(db, "DELETE FROM source_snapshot_runs WHERE account_id=? AND status='abandoned'").run(accountId);
  }).immediate();
}
export function abandonSourceOperation(db: Db, accountId: string, operationId: string): void {
  db.transaction(() => {
    stmt(
      db,
      "UPDATE source_connections SET ingestion_status='abandoned' WHERE account_id=? AND ingestion_operation_id=? AND ingestion_status='active'",
    ).run(accountId, operationId);
    stmt(
      db,
      "UPDATE source_snapshot_runs SET status='abandoned' WHERE account_id=? AND operation_id=? AND status='active'",
    ).run(accountId, operationId);
  }).immediate();
}
export function hasActiveSnapshot(db: Db, accountId: string, operationId: string | null): boolean {
  return !!stmt(db, "SELECT 1 FROM source_snapshot_runs WHERE account_id=? AND operation_id=? AND status='active'").get(
    accountId,
    operationId,
  );
}
export function insertSnapshot(
  db: Db,
  e: Extract<
    SourceEnvelope,
    {
      type: 'snapshot-begin';
    }
  >,
): void {
  stmt(
    db,
    "INSERT INTO source_snapshot_runs(id,account_id,operation_id,generation,scope_json,policy,status) VALUES(?,?,?,?,?,?,'active')",
  ).run(e.snapshotId, e.accountId, e.ingestionOperationId, e.generation, canonical(e.scope), e.policy);
}
export function updateSnapshotDigests(db: Db, id: string, digests: string[]): void {
  stmt(db, 'UPDATE source_snapshot_runs SET page_digests_json=? WHERE id=?').run(canonical(digests), id);
}
export function markSnapshotSeen(db: Db, id: string, key: string): void {
  stmt(db, 'INSERT OR IGNORE INTO source_snapshot_seen VALUES(?,?)').run(id, key);
}
export function isSnapshotSeen(db: Db, id: string, key: string): boolean {
  return !!stmt(db, 'SELECT 1 FROM source_snapshot_seen WHERE snapshot_id=? AND native_key=?').get(id, key);
}
export function finishSnapshot(db: Db, id: string): void {
  stmt(db, "UPDATE source_snapshot_runs SET status='completed',page_digests_json='[]' WHERE id=?").run(id);
  stmt(db, 'DELETE FROM source_snapshot_seen WHERE snapshot_id=?').run(id);
}
