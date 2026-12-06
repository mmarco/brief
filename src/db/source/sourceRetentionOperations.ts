/** Durable local release, separate from per-source deletion/projection journals. */
import type { Db } from '../index';
import { requireSource, type SourceKind } from '../../source/contract';
import { stmt } from '../statements';

export interface RetentionOperation {
  operationId: string;
  source: SourceKind;
  mode: 'keep' | 'delete';
  accountIds: string[];
  allAccounts: boolean;
  stage: 'release' | 'delete' | 'complete';
  errorCode: string | null;
}
interface Row {
  operation_id: string;
  source: SourceKind;
  mode: 'keep' | 'delete';
  account_ids: string;
  all_accounts: number;
  stage: RetentionOperation['stage'];
  error_code: string | null;
}
export function retentionOperations(db: Db, operationId?: string): RetentionOperation[] {
  // Historical migration fixtures use the shared account helpers before 037.
  // A stamped profile with a missing journal still throws; never bypass its fence.
  if (!db.prepare('SELECT 1 FROM schema_migrations WHERE version=37').get()) return [];
  const rows = db
    .prepare(
      `SELECT * FROM source_retention_operations ${operationId === undefined ? '' : 'WHERE operation_id=?'} ORDER BY rowid`,
    )
    .all(...(operationId === undefined ? [] : [operationId])) as Row[];
  return rows.map((r) => ({
    operationId: r.operation_id,
    source: r.source,
    mode: r.mode,
    accountIds: JSON.parse(r.account_ids) as string[],
    allAccounts: !!r.all_accounts,
    stage: r.stage,
    errorCode: r.error_code,
  }));
}
export function insertRetentionOperation(db: Db, op: RetentionOperation): void {
  db.prepare('INSERT INTO source_retention_operations VALUES(?,?,?,?,?,?,?)').run(
    op.operationId,
    op.source,
    op.mode,
    JSON.stringify(op.accountIds),
    Number(op.allAccounts),
    op.stage,
    op.errorCode,
  );
}
export function updateRetentionStage(
  db: Db,
  op: RetentionOperation,
  stage: RetentionOperation['stage'],
  error: string | null = null,
): void {
  db.prepare('UPDATE source_retention_operations SET stage=?,error_code=? WHERE operation_id=? AND source=?').run(
    stage,
    error,
    op.operationId,
    op.source,
  );
}
export function finishRetentionOperation(db: Db, id: string): boolean {
  return db
    .transaction(() => {
      if (retentionOperations(db, id).some((op) => op.stage !== 'complete')) return false;
      db.prepare('DELETE FROM source_retention_operations WHERE operation_id=?').run(id);
      return true;
    })
    .immediate();
}
const google = new Set<SourceKind>(['gmail', 'google-calendar', 'google-contacts']);
/** The Google account a journaled account id belongs to (tombstones keep the row after deletion). */
function accountKeyOf(db: Db, accountId: string): string | null {
  return (
    (
      db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(accountId) as
        { account_key: string } | undefined
    )?.account_key ?? null
  );
}
/** The source's account holding `key`, if Brief holds one. */
function accountIdOf(db: Db, source: SourceKind, key: string): string | null {
  return (
    (
      stmt(db, 'SELECT id FROM source_accounts WHERE source=? AND account_key=?').get(source, key) as
        { id: string } | undefined
    )?.id ?? null
  );
}
/**
 * A source-wide activation may discover new accounts; a named independent
 * account (by id or by key: an Apple account, a Microsoft account) conflicts
 * only with its own scope, so a key Brief does not hold yet conflicts only with
 * a whole-source operation. The Google sources share one credential per Google
 * account (add-multiple-google-accounts): a pending operation over one Google
 * account fences all three Google sources of that account and no other.
 * Without an account, any Google operation conflicts.
 */
export function retentionConflict(db: Db, source: SourceKind, accountId?: string, accountKey?: string): boolean {
  const ops = retentionOperations(db);
  if (google.has(source)) {
    const key = accountKey ?? (accountId === undefined ? undefined : (accountKeyOf(db, accountId) ?? undefined));
    return ops.some(
      (op) =>
        google.has(op.source) &&
        (key === undefined || op.allAccounts || op.accountIds.some((id) => accountKeyOf(db, id) === key)),
    );
  }
  const named = accountId ?? (accountKey === undefined ? undefined : accountIdOf(db, source, accountKey));
  return ops.some(
    (op) =>
      op.source === source &&
      (named === undefined || op.allAccounts || (named !== null && op.accountIds.includes(named))),
  );
}
export function requireNoRetentionConflict(db: Db, source: SourceKind, accountId?: string, accountKey?: string): void {
  requireSource(
    !retentionConflict(db, source, accountId, accountKey),
    'disconnect-pending: Retry the unfinished disconnection in Settings first',
  );
}
