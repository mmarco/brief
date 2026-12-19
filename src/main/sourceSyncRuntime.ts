import type { Db } from '../db';
import { enabledSourceAccountIds, getSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
  sourceSyncHealth,
  recordSourceSyncAttempt,
  recordSourceSyncOutcome,
} from '../db/source/sourceSyncSchedule';
import type { SourceKind } from '../source/contract';
import { SOURCE_SYNC_CADENCE_MS } from './sourceSyncCadence';
import {
  SOURCE_SYNC_LANE,
  retryDelayMs,
  type SyncKey,
  type SyncDue,
  type SyncRunResult,
  type SyncSchedulerPort,
  type SyncTrigger,
} from './sourceSyncScheduler';
import type { BackfillSpec } from './workers/backfill-protocol';
import type { AccountSyncOutcome, RunBackfillResult } from './workers/backfill-protocol.js';
import { safeSyncError, type SyncErrorCategory } from './sourceSyncErrors';
import type { SyncBlockedReason } from '../db/source/sourceSyncSchedule';
import { sourceCapabilities } from './platform/capabilities';
import { assertNever } from '../shared/web/assertNever';

function reconciliationSchedule(source: SourceKind, now: number): { reconciliationDueAt: number } | object {
  switch (source) {
    case 'imessage':
      return { reconciliationDueAt: now + 15 * 60_000 };
    case 'whatsapp':
      return { reconciliationDueAt: now + 30 * 60_000 };
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'apple-notes':
    case 'apple-calendar':
    case 'apple-contacts':
    case 'google-calendar':
    case 'google-contacts':
    case 'google-drive':
    case 'obsidian':
    case 'slack':
    case 'teams':
      return {};
    default:
      return assertNever(source);
  }
}

/** The block an account's own error code calls for, or null when it should back off and retry. */
export function blockedReasonFor(code: string): SyncBlockedReason | null {
  return blockedReasonOf(safeSyncError({ code }).category);
}

/**
 * The block a failure category calls for, or null when it backs off and retries. A lost browser session waits for
 * Reconnect and a changed web app waits for an update (add-browser-session-sources D7): neither retries by itself.
 */
function blockedReasonOf(category: SyncErrorCategory): SyncBlockedReason | null {
  if (category === 'permission') return 'permission-required';
  if (category === 'credential' || category === 'sign-in-needed') return 'reconnect-required';
  if (category === 'unavailable' || category === 'needs-update') return 'unavailable';
  return null;
}

/**
 * A scheduled run that threw, as the scheduler's result: a cancellation
 * yields, a permission, credential or unavailable failure blocks, anything
 * else (a run ended for stalling, `run-stalled`, among them) fails and backs
 * off. Only the allowlisted code is kept (sourceSyncErrors.ts).
 */
export function syncRunFailure(error: unknown): SyncRunResult {
  const safe = safeSyncError(error);
  const raw =
    error !== null && typeof error === 'object' && 'accountOutcomes' in error ? error.accountOutcomes : undefined;
  const accountOutcomes = Array.isArray(raw) ? (raw as AccountSyncOutcome[]) : undefined;
  if (safe.category === 'cancelled') return { state: 'yielded', ...(accountOutcomes ? { accountOutcomes } : {}) };
  const reason = blockedReasonOf(safe.category);
  if (reason)
    return {
      state: 'blocked',
      reason,
      errorCode: safe.code,
      ...(accountOutcomes ? { accountOutcomes } : {}),
    };
  return {
    state: 'failed',
    errorCode: safe.code,
    ...(safe.recoveryOperation ? { recoveryOperation: safe.recoveryOperation } : {}),
    ...(safe.retryAfterMs !== null ? { retryAfterMs: safe.retryAfterMs } : {}),
    ...(accountOutcomes ? { accountOutcomes } : {}),
  };
}

/**
 * Whether an explicit run of `spec` records its outcome on the schedule row. A files batch and a step that imports no
 * history (WhatsApp history and files, the Slack steps other than its check) do not.
 */
function recordsSyncOutcome(spec: BackfillSpec): boolean {
  return !(
    ((spec.kind === 'gmail' || spec.kind === 'outlook-mail') && spec.step === 'files') ||
    (spec.kind === 'apple-mail' && spec.sourceModel?.step === 'files') ||
    (spec.kind === 'imessage' && spec.step === 'files') ||
    (spec.kind === 'whatsapp' && spec.step !== 'messages') ||
    (spec.kind === 'slack' && spec.step !== 'check')
  );
}

/**
 * The accounts that `spec` runs. Apple Mail and Apple Notes run the one Apple Account (D2) and name no account, so the
 * enabled accounts of the source are read.
 */
function specAccounts(db: Db, spec: BackfillSpec): Array<{ accountId: string; generation: number }> {
  if (spec.kind === 'apple-contacts')
    return [{ accountId: spec.sourceModel.accountId, generation: spec.sourceModel.generation }];
  if ('sourceAccount' in spec && spec.sourceAccount)
    return [{ accountId: spec.sourceAccount.id, generation: spec.sourceAccount.generation }];
  return enabledSourceAccountIds(db, spec.kind).map((accountId) => ({
    accountId,
    generation: getSourceConnection(db, accountId).generation,
  }));
}

type ExplicitOutcome = { accountId: string; generation: number } & (
  | {
      state: 'completed';
      checkedAt?: number;
      recoveryOperation?: string;
      recoveryFailedAt?: number;
      verifiedAt?: number;
    }
  | { state: 'yielded'; recoveryOperation?: string; recoveryFailedAt?: number; verifiedAt?: number }
  | { state: 'failed'; errorCode: string; retryAfterMs?: number; recoveryOperation?: string }
);

/**
 * Write the outcomes of an explicit run (Connect, Reimport, the launch resume) on the schedule rows, as a scheduled
 * check writes them (make-source-imports-resilient D10). The rows are created first. A failure stores its code and its
 * time and backs off as a scheduled failure does, but never blocks the row: the browser account state shows a lost
 * sign-in or a changed page. The generation fence of the schedule owner drops the outcome of a stale run.
 */
function recordExplicitOutcomes(
  db: Db,
  outcomes: readonly ExplicitOutcome[],
  attemptedAt: number | undefined,
  now: number,
  random: () => number,
): void {
  // A run of an older generation, or of an account that is off or busy, changes no row (and seeds none).
  const current = outcomes.filter((o) => {
    try {
      const connection = getSourceConnection(db, o.accountId);
      return connection.enabled === 1 && connection.phase === 'idle' && connection.generation === o.generation;
    } catch {
      return false;
    }
  });
  if (!current.length) return;
  initializeSourceSyncSchedule(db);
  for (const account of current) {
    if (account.state === 'completed') {
      const source = getSourceAccount(db, account.accountId).source;
      recordSourceSyncOutcome(db, account.accountId, account.generation, {
        state: 'completed',
        checkedAt: account.checkedAt ?? now,
        ...(account.recoveryOperation ? { recoveryOperation: account.recoveryOperation } : {}),
        ...(account.recoveryFailedAt !== undefined ? { recoveryFailedAt: account.recoveryFailedAt } : {}),
        ...(account.verifiedAt !== undefined ? { verifiedAt: account.verifiedAt } : {}),
        nextEligibleAt: now + SOURCE_SYNC_CADENCE_MS[source],
        ...reconciliationSchedule(source, now),
      });
      continue;
    }
    if (account.state === 'yielded') {
      recordSourceSyncOutcome(db, account.accountId, account.generation, {
        state: 'yielded',
        nextEligibleAt: now,
        ...(account.recoveryOperation ? { recoveryOperation: account.recoveryOperation } : {}),
        ...(account.recoveryFailedAt !== undefined ? { recoveryFailedAt: account.recoveryFailedAt } : {}),
        ...(account.verifiedAt !== undefined ? { verifiedAt: account.verifiedAt } : {}),
      });
      continue;
    }
    const previous = sourceSyncHealth(db, account.accountId, account.generation);
    if (!previous) continue;
    if (attemptedAt !== undefined && !recordSourceSyncAttempt(db, account.accountId, account.generation, attemptedAt))
      continue;
    const failureCount = previous.failure_count + 1;
    recordSourceSyncOutcome(db, account.accountId, account.generation, {
      state: 'failed',
      failureCount,
      errorCode: account.errorCode,
      ...(account.recoveryOperation ? { recoveryOperation: account.recoveryOperation } : {}),
      failedAt: now,
      nextEligibleAt: now + Math.max(retryDelayMs(failureCount, random()), account.retryAfterMs ?? 0),
    });
  }
}

/** The outcomes that a run's per-account report gives, without the accounts that only committed a page. */
function explicitOutcomesOf(
  outcomes: readonly AccountSyncOutcome[],
  fallbackCode: string,
  retryAfterMs?: number,
): ExplicitOutcome[] {
  const out: ExplicitOutcome[] = [];
  for (const o of outcomes) {
    const account = { accountId: o.accountId, generation: o.generation };
    if (o.state === 'completed')
      out.push({
        ...account,
        state: 'completed',
        ...(o.checkedAt !== undefined ? { checkedAt: o.checkedAt } : {}),
        ...(o.recoveryOperation ? { recoveryOperation: o.recoveryOperation } : {}),
        ...(o.recoveryFailedAt !== undefined ? { recoveryFailedAt: o.recoveryFailedAt } : {}),
        ...(o.verifiedAt !== undefined ? { verifiedAt: o.verifiedAt } : {}),
      });
    else if (o.state === 'yielded')
      out.push({
        ...account,
        state: 'yielded',
        ...(o.recoveryOperation ? { recoveryOperation: o.recoveryOperation } : {}),
        ...(o.recoveryFailedAt !== undefined ? { recoveryFailedAt: o.recoveryFailedAt } : {}),
        ...(o.verifiedAt !== undefined ? { verifiedAt: o.verifiedAt } : {}),
      });
    else if (o.state === 'failed')
      out.push({
        ...account,
        state: 'failed',
        errorCode: o.errorCode !== undefined ? safeSyncError({ code: o.errorCode }).code : fallbackCode,
        ...(o.recoveryOperation ? { recoveryOperation: o.recoveryOperation } : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      });
  }
  return out;
}

/**
 * A failed explicit run of any source records its failure on the schedule row, as a scheduled check does (D10). A
 * cancellation or a superseded request records nothing. True when the run's failure was recorded.
 */
export function recordExplicitSyncFailure(
  db: Db,
  spec: BackfillSpec,
  error: unknown,
  attemptedAt: number,
  now: number,
  random: () => number = Math.random,
  attemptedAccounts?: readonly { accountId: string; generation: number }[],
): boolean {
  if (!recordsSyncOutcome(spec)) return false;
  const failure = syncRunFailure(error);
  if (failure.state !== 'failed' && failure.state !== 'blocked') return false;
  const errorCode = failure.errorCode ?? 'source-check-failed';
  const retryAfterMs = failure.state === 'failed' ? failure.retryAfterMs : undefined;
  const recoveryOperation = failure.state === 'failed' ? failure.recoveryOperation : undefined;
  const outcomes = failure.accountOutcomes
    ? explicitOutcomesOf(failure.accountOutcomes, errorCode, retryAfterMs).map((outcome) =>
        outcome.state === 'failed' && !outcome.recoveryOperation && recoveryOperation
          ? { ...outcome, recoveryOperation }
          : outcome,
      )
    : (attemptedAccounts ?? specAccounts(db, spec)).map((account) => ({
        ...account,
        state: 'failed' as const,
        errorCode,
        ...(recoveryOperation ? { recoveryOperation } : {}),
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      }));
  const scoped = attemptedAccounts
    ? outcomes.filter((o) =>
        attemptedAccounts.some((a) => a.accountId === o.accountId && a.generation === o.generation),
      )
    : outcomes;
  recordExplicitOutcomes(db, scoped, attemptedAt, now, random);
  return scoped.some((o) => o.state === 'failed');
}

/** Boot/manual terminal outcomes use the same durable health fence as automatic checks. */
export function recordExplicitSyncResult(
  db: Db,
  spec: BackfillSpec,
  result: RunBackfillResult,
  now: number,
  random: () => number = Math.random,
): void {
  if (!recordsSyncOutcome(spec)) return;
  const outcomes = result.accountOutcomes
    ? explicitOutcomesOf(result.accountOutcomes, 'source-check-failed')
    : specAccounts(db, spec).map((account) => ({
        ...account,
        ...(result.yielded ? { state: 'yielded' as const } : { state: 'completed' as const, checkedAt: now }),
      }));
  recordExplicitOutcomes(db, outcomes, undefined, now, random);
}

export interface SyncAdapter {
  executionKey(source: SourceKind, accountId: string): string;
  run(key: SyncTrigger): Promise<SyncRunResult>;
  /** D10: whether compose holds this account's acquisition now (main's Gmail read registry); held keys do not start. */
  held?(key: SyncKey): boolean;
}

/** Database-facing scheduler port; source adapters own credential/permission dispatch. */
export function sourceSyncPort(
  db: Db,
  adapter: SyncAdapter,
  random: () => number = Math.random,
  platform: string = process.platform,
): SyncSchedulerPort {
  const members = (executionKey: string): SyncDue[] => due().filter((row) => row.executionKey === executionKey);
  const failures = (accountId: string): number =>
    listSourceSyncHealth(db).find((row) => row.account_id === accountId)?.failure_count ?? 0;
  const due = (): SyncDue[] => {
    initializeSourceSyncSchedule(db);
    return listSourceSyncHealth(db)
      .filter((row) => sourceCapabilities(platform).sources.includes(getSourceAccount(db, row.account_id).source))
      .map((row) => {
        const source = getSourceAccount(db, row.account_id).source;
        return {
          accountId: row.account_id,
          executionKey: adapter.executionKey(source, row.account_id),
          lane: SOURCE_SYNC_LANE[source],
          generation: row.generation,
          nextEligibleAt: row.next_eligible_at,
          failureCount: row.failure_count,
          cadenceMs: SOURCE_SYNC_CADENCE_MS[source],
          blockedReason: row.blocked_reason,
        };
      });
  };
  return {
    due,
    ...(adapter.held ? { held: (key: SyncKey) => adapter.held!(key) } : {}),
    attempt(key: SyncKey, now: number): boolean {
      const group = members(key.executionKey);
      const current = group.find((row) => row.accountId === key.accountId && row.generation === key.generation);
      if (!current) return false;
      for (const row of group) recordSourceSyncAttempt(db, row.accountId, row.generation, now);
      return true;
    },
    run: (key) => adapter.run(key),
    settle(key, result, nextEligibleAt, now): void {
      // Nothing was checked: only the next time moves (no success, failure or error change).
      if (result.state === 'deferred') {
        for (const row of members(key.executionKey))
          recordSourceSyncOutcome(db, row.accountId, row.generation, { state: 'deferred', nextEligibleAt });
        return;
      }
      if (result.accountOutcomes?.length) {
        const current = members(key.executionKey);
        for (const account of result.accountOutcomes) {
          if (!current.some((row) => row.accountId === account.accountId && row.generation === account.generation))
            continue;
          if (account.state === 'committed') continue;
          const source = getSourceAccount(db, account.accountId).source;
          const completedNext = result.state === 'failed' ? now + SOURCE_SYNC_CADENCE_MS[source] : nextEligibleAt;
          // Each failed account is classified by its own code: a store run's result
          // comes from its first failure, which says nothing about the siblings.
          const blocked =
            account.state !== 'failed'
              ? null
              : account.errorCode !== undefined
                ? blockedReasonFor(account.errorCode)
                : result.state === 'blocked'
                  ? result.reason
                  : null;
          if (blocked) {
            recordSourceSyncOutcome(db, account.accountId, account.generation, {
              state: 'blocked',
              reason: blocked,
              errorCode: account.errorCode ?? (result.state === 'blocked' ? result.errorCode : undefined) ?? blocked,
              failedAt: now,
            });
            continue;
          }
          const accountFailures = failures(account.accountId) + 1;
          // A sibling failing inside a completed/yielded store run backs off on its own count.
          const failedNext = result.state === 'failed' ? nextEligibleAt : now + retryDelayMs(accountFailures, random());
          const outcome =
            account.state === 'completed'
              ? {
                  state: 'completed' as const,
                  checkedAt: account.checkedAt ?? now,
                  nextEligibleAt: completedNext,
                  ...(account.recoveryOperation ? { recoveryOperation: account.recoveryOperation } : {}),
                  ...(account.recoveryFailedAt !== undefined ? { recoveryFailedAt: account.recoveryFailedAt } : {}),
                  ...(account.verifiedAt !== undefined ? { verifiedAt: account.verifiedAt } : {}),
                  ...(result.state === 'completed' && result.reconciliationDueAt !== undefined
                    ? { reconciliationDueAt: result.reconciliationDueAt }
                    : {}),
                }
              : account.state === 'yielded'
                ? {
                    state: 'yielded' as const,
                    nextEligibleAt: now,
                    ...(account.recoveryOperation ? { recoveryOperation: account.recoveryOperation } : {}),
                    ...(account.recoveryFailedAt !== undefined ? { recoveryFailedAt: account.recoveryFailedAt } : {}),
                    ...(account.verifiedAt !== undefined ? { verifiedAt: account.verifiedAt } : {}),
                    ...(result.state === 'yielded' && result.reconciliationDueAt !== undefined
                      ? { reconciliationDueAt: result.reconciliationDueAt }
                      : {}),
                  }
                : {
                    state: 'failed' as const,
                    nextEligibleAt: failedNext,
                    errorCode: account.errorCode ?? 'source-check-failed',
                    ...(account.recoveryOperation
                      ? { recoveryOperation: account.recoveryOperation }
                      : result.state === 'failed' && result.recoveryOperation
                        ? { recoveryOperation: result.recoveryOperation }
                        : {}),
                    failureCount: accountFailures,
                    failedAt: now,
                  };
          recordSourceSyncOutcome(db, account.accountId, account.generation, outcome);
        }
        return;
      }
      const outcome =
        result.state === 'completed'
          ? {
              state: 'completed' as const,
              checkedAt: now,
              nextEligibleAt,
              ...(result.reconciliationDueAt !== undefined ? { reconciliationDueAt: result.reconciliationDueAt } : {}),
            }
          : result.state === 'yielded'
            ? {
                state: 'yielded' as const,
                nextEligibleAt: now,
                ...(result.reconciliationDueAt !== undefined
                  ? { reconciliationDueAt: result.reconciliationDueAt }
                  : {}),
              }
            : result.state === 'blocked'
              ? {
                  state: 'blocked' as const,
                  reason: result.reason,
                  errorCode: result.errorCode ?? result.reason,
                  failedAt: now,
                }
              : {
                  state: 'failed' as const,
                  nextEligibleAt,
                  errorCode: result.errorCode ?? 'source-check-failed',
                  ...(result.recoveryOperation ? { recoveryOperation: result.recoveryOperation } : {}),
                  failureCount: failures(key.accountId) + 1,
                  failedAt: now,
                };
      recordSourceSyncOutcome(db, key.accountId, key.generation, outcome);
    },
  };
}
