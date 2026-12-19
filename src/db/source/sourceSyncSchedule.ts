import type { Db } from '../index';
import { isAccountAuthenticationFailure, isFailureCode } from '../../shared/web/sourceFailureCodes';
import { stmt } from '../statements';

export type SyncBlockedReason = 'permission-required' | 'reconnect-required' | 'unavailable';
export type SyncOutcome =
  | {
      state: 'completed';
      checkedAt: number;
      nextEligibleAt: number;
      reconciliationDueAt?: number;
      recoveryOperation?: string;
      recoveryFailedAt?: number;
      verifiedAt?: number;
    }
  | {
      state: 'yielded';
      nextEligibleAt: number;
      reconciliationDueAt?: number;
      recoveryOperation?: string;
      recoveryFailedAt?: number;
      verifiedAt?: number;
    }
  /** `failedAt`: when the failure was recorded; the status read hides it once a later page commits (D10). */
  | {
      state: 'failed';
      nextEligibleAt: number;
      errorCode: string;
      failureCount: number;
      failedAt?: number;
      recoveryOperation?: string;
    }
  | { state: 'blocked'; reason: SyncBlockedReason; errorCode: string; failedAt?: number }
  /** Nothing was checked (a source's own pause): only the next eligible time moves. */
  | { state: 'deferred'; nextEligibleAt: number };

export interface SourceSyncHealth {
  account_id: string;
  generation: number;
  last_attempt_at: number | null;
  last_success_at: number | null;
  next_eligible_at: number;
  failure_count: number;
  error_code: string | null;
  failed_at: number | null;
  blocked_reason: SyncBlockedReason | null;
  reconciliation_due_at: number | null;
  recovery_operation: string | null;
}

/** Seed only explicit enabled, idle accounts; never turn a retained account on.
 * A new generation (Reconnect, Reimport) is a new account history: none of the
 * previous generation's check times or errors carry over.
 * The scheduler reads its due set often on the main thread, so the write lock
 * is taken only when an enabled account is missing a row or changed generation. */
export function initializeSourceSyncSchedule(db: Db): void {
  const stale = stmt(
    db,
    `SELECT 1 FROM source_connections c
    LEFT JOIN source_sync_schedule s ON s.account_id=c.account_id
    WHERE c.enabled=1 AND c.phase='idle' AND (s.account_id IS NULL OR s.generation<>c.generation)
    LIMIT 1`,
  ).get();
  if (!stale) return;
  db.transaction(() => {
    stmt(
      db,
      `INSERT INTO source_sync_schedule(account_id,generation)
      SELECT account_id,generation FROM source_connections
      WHERE enabled=1 AND phase='idle'
      ON CONFLICT(account_id) DO UPDATE SET
        generation=excluded.generation, next_eligible_at=0,
        failure_count=0, error_code=NULL, failed_at=NULL, blocked_reason=NULL,
        last_attempt_at=NULL, last_success_at=NULL, reconciliation_due_at=NULL, recovery_operation=NULL
      WHERE source_sync_schedule.generation<>excluded.generation`,
    ).run();
  }).immediate();
}

export function listSourceSyncHealth(db: Db): SourceSyncHealth[] {
  return stmt(
    db,
    `SELECT s.* FROM source_sync_schedule s
    JOIN source_connections c ON c.account_id=s.account_id
    WHERE c.enabled=1 AND c.phase='idle' AND c.generation=s.generation
    ORDER BY s.next_eligible_at,s.account_id`,
  ).all() as SourceSyncHealth[];
}

/** The current health of one enabled, idle source binding. */
export function sourceSyncHealth(db: Db, accountId: string, generation: number): SourceSyncHealth | null {
  return (
    (stmt(
      db,
      `SELECT s.* FROM source_sync_schedule s
    JOIN source_connections c ON c.account_id=s.account_id
    WHERE s.account_id=? AND s.generation=? AND c.enabled=1 AND c.phase='idle'
      AND c.generation=s.generation`,
    ).get(accountId, generation) as SourceSyncHealth | undefined) ?? null
  );
}

export function currentSourceSyncReconnectWarning(db: Db, accountId: string): SourceSyncHealth | null {
  const row = stmt(
    db,
    `SELECT s.* FROM source_sync_schedule s
      JOIN source_connections c ON c.account_id=s.account_id AND c.generation=s.generation
      WHERE s.account_id=? AND c.enabled=1 AND c.phase='idle'
        AND s.blocked_reason='reconnect-required' AND s.error_code IS NOT NULL`,
  ).get(accountId) as SourceSyncHealth | undefined;
  return row && isAccountAuthenticationFailure(row.error_code) ? row : null;
}

/** A stale attempt may not change health after Disconnect/Reimport. */
export function recordSourceSyncAttempt(db: Db, accountId: string, generation: number, at: number): boolean {
  return (
    stmt(
      db,
      `UPDATE source_sync_schedule SET last_attempt_at=?
    WHERE account_id=? AND generation=? AND EXISTS (
      SELECT 1 FROM source_connections c WHERE c.account_id=?
      AND c.enabled=1 AND c.phase='idle' AND c.generation=?)`,
    ).run(at, accountId, generation, accountId, generation).changes === 1
  );
}

/** Record a source reader incompatibility without changing the shared browser identity. */
export function recordSourceNeedsUpdate(
  db: Db,
  accountId: string,
  generation: number,
  operation: string,
  at: number,
  nextEligibleAt: number,
): boolean {
  if (!/^[A-Za-z][\w.-]{0,63}$/.test(operation)) return false;
  initializeSourceSyncSchedule(db);
  const previous = sourceSyncHealth(db, accountId, generation);
  if (!previous) return false;
  return recordSourceSyncOutcome(db, accountId, generation, {
    state: 'failed',
    errorCode: 'source-needs-update',
    recoveryOperation: operation,
    failedAt: at,
    failureCount: previous.failure_count + 1,
    nextEligibleAt,
  });
}

/**
 * Only a validated terminal completion advances last_success_at. A failed or blocked outcome writes its error code and
 * its failure time. Completion clears both. A yield clears them only after a newer page commits (D10).
 */
export function recordSourceSyncOutcome(db: Db, accountId: string, generation: number, outcome: SyncOutcome): boolean {
  const recorded = applySyncOutcome(db, accountId, generation, outcome);
  if (recorded && (outcome.state === 'failed' || outcome.state === 'blocked')) {
    const source = stmt(db, 'SELECT source FROM source_accounts WHERE id=?').pluck().get(accountId);
    const code = isFailureCode(outcome.errorCode) ? outcome.errorCode : 'source-check-failed';
    console.warn(`[source-import] source=${source} stage=sync code=${code}`);
  }
  return recorded;
}

function applySyncOutcome(db: Db, accountId: string, generation: number, outcome: SyncOutcome): boolean {
  if (outcome.state === 'deferred' || outcome.state === 'yielded') {
    // A yield can mean cancellation before the first page. Keep its prior failure until a newer page commits.
    const updated =
      stmt(
        db,
        `UPDATE source_sync_schedule AS s SET next_eligible_at=?,
          reconciliation_due_at=COALESCE(?,s.reconciliation_due_at),
          (error_code,failed_at,blocked_reason)=(
            SELECT s.error_code,s.failed_at,s.blocked_reason
            WHERE s.error_code='source-needs-update' OR ?='deferred' OR (s.failed_at IS NOT NULL AND
              (c.last_committed_at IS NULL OR c.last_committed_at<=s.failed_at)))
        FROM source_connections c WHERE s.account_id=? AND s.generation=?
          AND c.account_id=s.account_id AND c.generation=s.generation AND c.enabled=1 AND c.phase='idle'`,
      ).run(
        outcome.nextEligibleAt,
        outcome.state === 'yielded' ? (outcome.reconciliationDueAt ?? null) : null,
        outcome.state,
        accountId,
        generation,
      ).changes === 1;
    if (updated && outcome.state === 'yielded') clearVerifiedSourceWarning(db, accountId, generation, outcome);
    return updated;
  }
  if (outcome.state === 'failed' && outcome.errorCode !== 'source-needs-update') {
    const existing = sourceSyncHealth(db, accountId, generation);
    if (existing?.error_code === 'source-needs-update') {
      return (
        stmt(
          db,
          `UPDATE source_sync_schedule SET next_eligible_at=?, failure_count=?
          WHERE account_id=? AND generation=? AND error_code='source-needs-update'
          AND EXISTS (SELECT 1 FROM source_connections c WHERE c.account_id=?
            AND c.enabled=1 AND c.phase='idle' AND c.generation=?)`,
        ).run(outcome.nextEligibleAt, outcome.failureCount, accountId, generation, accountId, generation).changes === 1
      );
    }
  }
  if (outcome.state === 'completed') {
    const existing = sourceSyncHealth(db, accountId, generation);
    if (
      existing?.error_code === 'source-needs-update' &&
      (!outcome.recoveryOperation ||
        outcome.recoveryOperation !== existing.recovery_operation ||
        outcome.recoveryFailedAt !== existing.failed_at ||
        existing.failed_at === null ||
        (outcome.verifiedAt ?? outcome.checkedAt) <= existing.failed_at)
    ) {
      return (
        stmt(
          db,
          `UPDATE source_sync_schedule SET last_success_at=?, next_eligible_at=?,
          reconciliation_due_at=COALESCE(?,reconciliation_due_at)
          WHERE account_id=? AND generation=? AND error_code='source-needs-update'
          AND EXISTS (SELECT 1 FROM source_connections c WHERE c.account_id=?
            AND c.enabled=1 AND c.phase='idle' AND c.generation=?)`,
        ).run(
          outcome.checkedAt,
          Math.min(outcome.nextEligibleAt, outcome.checkedAt + 30 * 60_000),
          outcome.reconciliationDueAt ?? null,
          accountId,
          generation,
          accountId,
          generation,
        ).changes === 1
      );
    }
  }
  const values =
    outcome.state === 'completed'
      ? [outcome.checkedAt, outcome.nextEligibleAt, 0, null, null, null, outcome.reconciliationDueAt ?? null]
      : outcome.state === 'failed'
        ? [null, outcome.nextEligibleAt, outcome.failureCount, outcome.errorCode, outcome.failedAt ?? null, null, null]
        : [null, 0, null, outcome.errorCode, outcome.failedAt ?? null, outcome.reason, null];
  return (
    stmt(
      db,
      `UPDATE source_sync_schedule SET
      last_success_at=COALESCE(?,last_success_at), next_eligible_at=?,
      failure_count=COALESCE(?,failure_count), error_code=?, failed_at=?, blocked_reason=?,
      reconciliation_due_at=COALESCE(?,reconciliation_due_at),
      recovery_operation=CASE WHEN ? IS NOT NULL THEN ? WHEN ?='blocked' THEN recovery_operation ELSE NULL END
    WHERE account_id=? AND generation=? AND EXISTS (
      SELECT 1 FROM source_connections c WHERE c.account_id=?
      AND c.enabled=1 AND c.phase='idle' AND c.generation=?)`,
    ).run(
      ...values,
      outcome.state === 'failed' ? (outcome.recoveryOperation ?? null) : null,
      outcome.state === 'failed' ? (outcome.recoveryOperation ?? null) : null,
      outcome.state,
      accountId,
      generation,
      accountId,
      generation,
    ).changes === 1
  );
}

/** Clear only the warning captured before the exact read returned, in the current connection generation. */
function clearVerifiedSourceWarning(
  db: Db,
  accountId: string,
  generation: number,
  proof: { recoveryOperation?: string; recoveryFailedAt?: number; verifiedAt?: number },
): boolean {
  if (!proof.recoveryOperation || proof.recoveryFailedAt === undefined || proof.verifiedAt === undefined) return false;
  if (proof.verifiedAt <= proof.recoveryFailedAt) return false;
  return (
    stmt(
      db,
      `UPDATE source_sync_schedule SET error_code=NULL, failed_at=NULL, blocked_reason=NULL,
        recovery_operation=NULL, failure_count=0
      WHERE account_id=? AND generation=? AND error_code='source-needs-update'
        AND recovery_operation=? AND failed_at=?
        AND EXISTS (SELECT 1 FROM source_connections c WHERE c.account_id=?
          AND c.enabled=1 AND c.phase='idle' AND c.generation=?)`,
    ).run(accountId, generation, proof.recoveryOperation, proof.recoveryFailedAt, accountId, generation).changes === 1
  );
}

/**
 * Lift a block whose cause the caller has just seen go away: only a row
 * blocked with exactly `errorCode` is cleared (due again now, its error gone;
 * failure count and success time unchanged). Any other block stays, since a
 * blocked row is never re-evaluated automatically. Read first, so the common
 * case (nothing blocked) takes no write lock. True when a block was lifted.
 */
export function clearSourceSyncBlock(db: Db, accountId: string, errorCode: string): boolean {
  if (
    !stmt(
      db,
      `SELECT 1 FROM source_sync_schedule
    WHERE account_id=? AND blocked_reason IS NOT NULL AND error_code=?`,
    ).get(accountId, errorCode)
  )
    return false;
  return (
    stmt(
      db,
      `UPDATE source_sync_schedule SET blocked_reason=NULL,
      error_code=CASE WHEN recovery_operation IS NOT NULL THEN 'source-needs-update' ELSE NULL END,
      next_eligible_at=0
    WHERE account_id=? AND blocked_reason IS NOT NULL AND error_code=?`,
    ).run(accountId, errorCode).changes === 1
  );
}

/** Clear only the reconnect warning observed before an exact identity read. */
export function clearSourceSyncWarningIfUnchanged(db: Db, warning: SourceSyncHealth): boolean {
  if (warning.blocked_reason !== 'reconnect-required' || !isAccountAuthenticationFailure(warning.error_code))
    return false;
  return (
    stmt(
      db,
      `UPDATE source_sync_schedule SET blocked_reason=NULL,
        error_code=CASE WHEN recovery_operation IS NOT NULL THEN 'source-needs-update' ELSE NULL END,
        failed_at=CASE WHEN recovery_operation IS NOT NULL THEN failed_at ELSE NULL END,
        next_eligible_at=0
      WHERE account_id=? AND generation=? AND blocked_reason='reconnect-required'
        AND error_code=? AND failed_at IS ? AND last_attempt_at IS ?
        AND failure_count=? AND next_eligible_at=? AND last_success_at IS ?
        AND EXISTS (SELECT 1 FROM source_connections c WHERE c.account_id=?
          AND c.generation=? AND c.enabled=1 AND c.phase='idle')`,
    ).run(
      warning.account_id,
      warning.generation,
      warning.error_code,
      warning.failed_at,
      warning.last_attempt_at,
      warning.failure_count,
      warning.next_eligible_at,
      warning.last_success_at,
      warning.account_id,
      warning.generation,
    ).changes === 1
  );
}
