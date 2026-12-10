import { requireNoRetentionConflict } from './sourceRetentionOperations';
import { stmt } from '../statements';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { invalidateSourceBuffers } from '../../shared/node/sourceLifecycle';
import { requireSource, SOURCE_KINDS, type SourceKind } from '../../source/contract';
export interface SourceAccount {
  id: string;
  source: SourceKind;
  account_key: string;
  label: string | null;
}
export interface SourceConnection {
  account_id: string;
  enabled: number;
  generation: number;
  connection_operation_id: string;
  phase: 'idle' | 'disconnecting' | 'deleting' | 'error';
  ingestion_operation_id: string | null;
  stream_id: string | null;
  ingestion_generation: number | null;
  ingestion_status: 'active' | 'completed' | 'abandoned' | null;
  last_sequence: number;
  /** The time of the last committed page of any operation (make-source-imports-resilient D10), or null. */
  last_committed_at: number | null;
}
export function sourceAccountIds(db: Db, source: SourceKind): string[] {
  return (db.prepare('SELECT id FROM source_accounts WHERE source=?').all(source) as Array<{ id: string }>).map(
    (row) => row.id,
  );
}
/** The distinct keys of the enabled accounts of `sources`, in key order. */
export function enabledSourceAccountKeys(db: Db, sources: readonly SourceKind[]): string[] {
  return db
    .prepare(
      `SELECT DISTINCT a.account_key FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE c.enabled=1 AND a.source IN (SELECT value FROM json_each(?)) ORDER BY a.account_key`,
    )
    .pluck()
    .all(JSON.stringify(sources)) as string[];
}
/** Whether an account with `key` is enabled for one of `sources`. */
export function enabledSourceAccountWithKey(db: Db, sources: readonly SourceKind[], key: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.account_key=? AND c.enabled=1 AND a.source IN (SELECT value FROM json_each(?)) LIMIT 1`,
    )
    .get(key, JSON.stringify(sources));
}
/** The ids of the enabled accounts of `source`, in id order. */
export function enabledSourceAccountIds(db: Db, source: SourceKind): string[] {
  return db
    .prepare(
      `SELECT a.id FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.source=? AND c.enabled=1 ORDER BY a.id`,
    )
    .pluck()
    .all(source) as string[];
}
/** The ids of the enabled accounts of `sources` with `key`. */
export function enabledSourceAccountIdsWithKey(db: Db, sources: readonly SourceKind[], key: string): string[] {
  return db
    .prepare(
      `SELECT a.id FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE a.account_key=? AND c.enabled=1 AND a.source IN (SELECT value FROM json_each(?)) ORDER BY a.id`,
    )
    .pluck()
    .all(key, JSON.stringify(sources)) as string[];
}
export function sourceAccountKey(db: Db, id: string): string | undefined {
  return (
    db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(id) as { account_key: string } | undefined
  )?.account_key;
}
export function sourceAccountKeyRow(db: Db, id: string): { account_key: string } {
  return db.prepare('SELECT account_key FROM source_accounts WHERE id=?').get(id) as { account_key: string };
}
export function googleDriveAccountId(db: Db, accountKey: string): string | undefined {
  return (
    db.prepare("SELECT id FROM source_accounts WHERE source='google-drive' AND account_key=?").get(accountKey) as
      { id: string } | undefined
  )?.id;
}
export function sourceAccountGenerations(db: Db): Array<{ id: string; generation: number }> {
  return db
    .prepare('SELECT a.id,c.generation FROM source_accounts a JOIN source_connections c ON c.account_id=a.id')
    .all() as Array<{ id: string; generation: number }>;
}
export function connectedWhatsappAccount(db: Db, id: string): boolean {
  return !!db
    .prepare(
      "SELECT 1 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.id=? AND a.source='whatsapp' AND c.phase!='deleting'",
    )
    .get(id);
}
/**
 * Whether any source account is enabled, or disconnected with its records kept (first-run Setup's launch rule,
 * self-contained-mac-install D6). An account Brief only discovered (an Apple Calendar account never imported) is neither.
 */
export function hasEnabledOrRetainedSourceAccount(db: Db): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    WHERE c.enabled=1 OR EXISTS(SELECT 1 FROM source_records r WHERE r.account_id=a.id) LIMIT 1`,
    )
    .get();
}
export function checkSourceModel(db: Db): void {
  const state = stmt(db, 'SELECT format_version FROM source_model_state WHERE singleton=1').get() as
    | {
        format_version: number;
      }
    | undefined;
  requireSource(state?.format_version === 1, 'unsupported-source-model');
}
export function getSourceAccount(db: Db, id: string): SourceAccount {
  checkSourceModel(db);
  const row = stmt(db, 'SELECT * FROM source_accounts WHERE id=?').get(id) as SourceAccount | undefined;
  requireSource(row, 'unknown-account');
  return row;
}
export function ensureSourceAccount(
  db: Db,
  source: SourceKind,
  accountKey: string,
  label: string | null = null,
): SourceAccount {
  checkSourceModel(db);
  requireSource(accountKey.length > 0, 'empty-account-key');
  requireSource((SOURCE_KINDS as readonly string[]).includes(source), 'unregistered-source');
  return db
    .transaction(() => {
      stmt(
        db,
        'INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,?,?,?) ON CONFLICT(source,account_key) DO UPDATE SET label=excluded.label',
      ).run(randomUUID(), source, accountKey, label);
      const account = stmt(db, 'SELECT * FROM source_accounts WHERE source=? AND account_key=?').get(
        source,
        accountKey,
      ) as SourceAccount;
      stmt(db, 'INSERT OR IGNORE INTO source_connections(account_id,connection_operation_id) VALUES(?,?)').run(
        account.id,
        randomUUID(),
      );
      return account;
    })
    .immediate();
}
/**
 * An account whose Disconnect or deletion is under way. Its records are hidden
 * everywhere: search and Ask (sourceEligibleSql, both purposes), Content and the source cards
 * (task 14.3).
 */
export const HIDDEN_PHASES_SQL = "('deleting','disconnecting')";
export function phaseHidden(phase: SourceConnection['phase']): boolean {
  return phase === 'deleting' || phase === 'disconnecting';
}
export function getSourceConnection(db: Db, accountId: string): SourceConnection {
  getSourceAccount(db, accountId);
  const row = stmt(db, 'SELECT * FROM source_connections WHERE account_id=?').get(accountId) as
    SourceConnection | undefined;
  requireSource(row, 'disabled-account');
  return row;
}
export function setSourceEnabled(db: Db, accountId: string, enabled: boolean): SourceConnection {
  const account = getSourceAccount(db, accountId);
  const result = db
    .transaction(() => {
      if (enabled) requireNoRetentionConflict(db, account.source, accountId);
      stmt(
        db,
        "UPDATE source_connections SET enabled=?,generation=generation+1,connection_operation_id=?,ingestion_status=CASE WHEN ingestion_operation_id IS NULL THEN NULL ELSE 'abandoned' END WHERE account_id=?",
      ).run(Number(enabled), randomUUID(), accountId);
      stmt(db, "UPDATE source_snapshot_runs SET status='abandoned' WHERE account_id=? AND status='active'").run(
        accountId,
      );
      return getSourceConnection(db, accountId);
    })
    .immediate();
  invalidateSourceBuffers(db, accountId);
  return result;
}
/** A new never-reused ID is allocated here, never accepted from a connector. */
export function beginSourceOperation(db: Db, accountId: string, streamId: string): SourceConnection {
  requireSource(streamId.length > 0, 'empty-stream');
  const result = db
    .transaction(() => {
      const c = getSourceConnection(db, accountId);
      requireSource(c.enabled && c.phase === 'idle', 'disabled-account');
      stmt(db, "UPDATE source_snapshot_runs SET status='abandoned' WHERE account_id=? AND status='active'").run(
        accountId,
      );
      // Every receipt the account holds belongs to an earlier operation, which
      // checkOperation now refuses as stale, so none can be replayed again
      // (reclaim-profile-storage D1). Left in place they only grow: 1.3 million
      // rows and 812 MB on a real profile.
      stmt(db, 'DELETE FROM source_batch_receipts WHERE account_id=?').run(accountId);
      stmt(
        db,
        "UPDATE source_connections SET ingestion_operation_id=?,stream_id=?,ingestion_generation=generation,ingestion_status='active',last_sequence=-1 WHERE account_id=?",
      ).run(randomUUID(), streamId, accountId);
      return getSourceConnection(db, accountId);
    })
    .immediate();
  invalidateSourceBuffers(db, accountId);
  return result;
}
