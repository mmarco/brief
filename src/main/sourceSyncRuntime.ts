import type { Db } from '../db';
import { getSourceAccount, getSourceConnection } from '../db/source/sourceAccounts';
import {
  initializeSourceSyncSchedule,
  listSourceSyncHealth,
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
import { safeSyncError } from './sourceSyncErrors';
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
      return {};
    default:
      return assertNever(source);
  }
}

/** The block an account's own error code calls for, or null when it should back off and retry. */
export function blockedReasonFor(code: string): SyncBlockedReason | null {
  const { category } = safeSyncError({ code });
  return category === 'permission'
    ? 'permission-required'
    : category === 'credential'
      ? 'reconnect-required'
      : category === 'unavailable'
        ? 'unavailable'
        : null;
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
  if (safe.category === 'permission' || safe.category === 'credential' || safe.category === 'unavailable')
    return {
      state: 'blocked',
      reason:
        safe.category === 'permission'
          ? 'permission-required'
          : safe.category === 'credential'
            ? 'reconnect-required'
            : 'unavailable',
      errorCode: safe.code,
      ...(accountOutcomes ? { accountOutcomes } : {}),
    };
  return {
    state: 'failed',
    errorCode: safe.code,
    ...(safe.retryAfterMs !== null ? { retryAfterMs: safe.retryAfterMs } : {}),
    ...(accountOutcomes ? { accountOutcomes } : {}),
  };
}

/** A failed explicit Gmail metadata check must not leave an older unavailable block in place. */
export function recordExplicitGmailSyncFailure(
  db: Db,
  spec: BackfillSpec,
  error: unknown,
  attemptedAt: number,
  now: number,
  random: () => number = Math.random,
): boolean {
  if (spec.kind !== 'gmail' || spec.step !== 'metadata') return false;
  const account = spec.sourceAccount;
  let current;
  try {
    current = getSourceConnection(db, account.id);
  } catch {
    return false;
  }
  if (!current.enabled || current.phase !== 'idle' || current.generation !== account.generation) return false;
  const failure = syncRunFailure(error);
  // Cancellation and superseded requests must never reopen automatic acquisition.
  if (failure.state !== 'failed' && failure.state !== 'blocked') return false;
  initializeSourceSyncSchedule(db);
  const previous = listSourceSyncHealth(db).find(
    (row) => row.account_id === account.id && row.generation === account.generation,
  );
  if (!previous || !recordSourceSyncAttempt(db, account.id, account.generation, attemptedAt)) return false;
  if (failure.state === 'blocked')
    return recordSourceSyncOutcome(db, account.id, account.generation, {
      state: 'blocked',
      reason: failure.reason,
      errorCode: failure.errorCode ?? 'source-check-failed',
    });
  const failureCount = previous.failure_count + 1;
  return recordSourceSyncOutcome(db, account.id, account.generation, {
    state: 'failed',
    failureCount,
    errorCode: failure.errorCode ?? 'source-check-failed',
    nextEligibleAt: now + Math.max(retryDelayMs(failureCount, random()), failure.retryAfterMs ?? 0),
  });
}

/** Boot/manual terminal outcomes use the same durable health fence as automatic checks. */
export function recordExplicitSyncResult(db: Db, spec: BackfillSpec, result: RunBackfillResult, now: number): void {
  if (
    ((spec.kind === 'gmail' || spec.kind === 'outlook-mail') && spec.step === 'files') ||
    (spec.kind === 'apple-mail' && spec.sourceModel?.step === 'files') ||
    (spec.kind === 'imessage' && spec.step === 'files') ||
    (spec.kind === 'whatsapp' && spec.step !== 'messages') ||
    (spec.kind === 'slack' && spec.step !== 'check')
  )
    return;
  initializeSourceSyncSchedule(db);
  const fallback =
    spec.kind === 'apple-contacts'
      ? { accountId: spec.sourceModel.accountId, generation: spec.sourceModel.generation }
      : 'sourceAccount' in spec && spec.sourceAccount
        ? { accountId: spec.sourceAccount.id, generation: spec.sourceAccount.generation }
        : undefined;
  const outcomes =
    result.accountOutcomes ??
    (fallback
      ? [{ ...fallback, state: result.yielded ? ('yielded' as const) : ('completed' as const), checkedAt: now }]
      : []);
  for (const account of outcomes) {
    if (account.state === 'completed') {
      const source = getSourceAccount(db, account.accountId).source;
      recordSourceSyncOutcome(db, account.accountId, account.generation, {
        state: 'completed',
        checkedAt: account.checkedAt ?? now,
        nextEligibleAt: now + SOURCE_SYNC_CADENCE_MS[source],
        ...reconciliationSchedule(source, now),
      });
    } else if (account.state === 'yielded')
      recordSourceSyncOutcome(db, account.accountId, account.generation, { state: 'yielded', nextEligibleAt: now });
  }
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
        for (const account of result.accountOutcomes) {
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
                  ...(result.state === 'completed' && result.reconciliationDueAt !== undefined
                    ? { reconciliationDueAt: result.reconciliationDueAt }
                    : {}),
                }
              : account.state === 'yielded'
                ? {
                    state: 'yielded' as const,
                    nextEligibleAt: now,
                    ...(result.state === 'yielded' && result.reconciliationDueAt !== undefined
                      ? { reconciliationDueAt: result.reconciliationDueAt }
                      : {}),
                  }
                : {
                    state: 'failed' as const,
                    nextEligibleAt: failedNext,
                    errorCode: account.errorCode ?? 'source-check-failed',
                    failureCount: accountFailures,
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
              ? { state: 'blocked' as const, reason: result.reason, errorCode: result.errorCode ?? result.reason }
              : {
                  state: 'failed' as const,
                  nextEligibleAt,
                  errorCode: result.errorCode ?? 'source-check-failed',
                  failureCount: failures(key.accountId) + 1,
                };
      recordSourceSyncOutcome(db, key.accountId, key.generation, outcome);
    },
  };
}
