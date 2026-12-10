/**
 * The one Disconnect path, for every source. The Google sources of one Google
 * account share that account's credential, so they disconnect together as a
 * group scoped to that account (`disconnectSources` with `{ accountKey }`,
 * add-multiple-google-accounts); the accounts of Apple Calendar, Mail and Notes are
 * independent, so one may be named and only that account is disabled,
 * deleted and reported.
 * Stopping a source and deleting its imported data are separate choices; an
 * omitted or unknown choice never deletes.
 *
 *   validate ─▶ disable (+ mark deleting) in one transaction ─▶ quiesce the run
 *     ─▶ release helpers and local credentials (both modes)
 *     ─▶ release the browser session of each account no source of its provider still uses (both modes)
 *     ─▶ keep:   done; records, files and checkpoints stay browsable
 *     ─▶ delete: records page by page (worker) ─▶ files ─▶ reset progress
 *
 * Both choices have a durable operation identity and fixed scope. Local
 * failures leave it pending for boot or an identity-only Retry. Independent
 * operations continue; persistence failures propagate. Saved chats stay (D50).
 */
import {
  retentionOperations,
  updateRetentionStage,
  finishRetentionOperation,
  type RetentionOperation,
} from '../db/source/sourceRetentionOperations';
import type { Db } from '../db';
import { requireSource } from '../source/contract';
import { getSourceConnection, sourceAccountKey } from '../db/source/sourceAccounts';
import { clearLaunchLocationNaming } from '../db/launchLocation';
import { writeWithoutHolding } from '../db/writeRetry';
import { enabledGoogleCalendarAccounts } from '../db/google/googleCalendarAccounts';
import { enabledGoogleContactsAccounts } from '../db/google/googleContactsAccounts';
import { googleDriveAccounts } from '../db/google/googleDriveAccounts';
import type { BrowserAccountKey } from '../shared/web/browserSession';
import { browserAccountsToRelease } from './browser-session/disconnect';
import {
  acceptSourceRetention,
  adoptRetentionOperations,
  type RetentionTarget,
  deletingAccounts,
  finishSourceAccountDeletion,
  isMigratedSource,
  isRetentionMode,
  migratedAccounts,
  MIGRATED_SOURCES,
  type MigratedSource,
  type RetentionMode,
} from '../db/source/sourceRetention';

export interface RetentionPorts {
  /** Drop queued checks/reimports after generation fencing, before waiting on the active run. */
  removeScheduled?(source: MigratedSource, accountIds: readonly string[]): void;
  /** Abort the source's running import and wait, bounded, for it to settle. One account, when named. */
  quiesce(source: MigratedSource, accountId?: string): Promise<void>;
  /**
   * Release helpers and local credentials. Both modes; never the original
   * store or a macOS grant. `scope` names what the operation covers: this
   * member's accounts and the Google accounts of every member of the
   * operation (a Calendar-only Google account's Gmail member has no account
   * of its own, but its credential is still released with Gmail).
   */
  release(source: MigratedSource, mode: RetentionMode, replay: boolean, scope: RetentionScope): Promise<void> | void;
  /** Remove every record of one deleting account in bounded transactions (off main). */
  deleteRecords(source: MigratedSource, accountId: string): Promise<void>;
  /** Remove the account's journaled files; throws while any removal is still pending. */
  cleanupFiles(source: MigratedSource, accountId: string): Promise<void>;
  /** After an account's deletion is finished: bring derived data up to it (the Contact projection); throws while it has not followed. */
  settle?(source: MigratedSource, accountId: string): Promise<void>;
  /**
   * After a successful release (Keep or Delete): settle the scope's waiting Delete from Brief jobs now that a helper
   * store they waited on is gone (erase-helper-cached-records), instead of at the next launch. Never fails the
   * operation: a job that still waits says so itself.
   */
  afterRelease?(source: MigratedSource, scope: RetentionScope): Promise<void>;
  /**
   * After a successful release (Keep or Delete): release the browser session of an account that no source of its
   * provider still has enabled (add-browser-session-sources D11). It deletes the browser account after its leases
   * settle, and removes the provider's site data or the whole profile when no account needs them.
   */
  releaseBrowserSession?(account: BrowserAccountKey): Promise<void>;
}
export interface RetentionResult {
  cleanup: 'complete' | 'pending';
  error?: string;
}
export interface RetentionScope {
  accountIds: readonly string[];
  /** Every account of the source (a whole-source operation). */
  allAccounts: boolean;
  /** The distinct account keys of every member's accounts in this operation. */
  accountKeys: readonly string[];
}

/**
 * A Google account's Calendar, Contacts or Drive may still be imported while that account's disconnected Gmail data
 * is being deleted: they share the account's sign-in. Other Google accounts never count.
 */
export function googleSiblingEnabled(db: Db, key: string): boolean {
  return (
    enabledGoogleCalendarAccounts(db).some((a) => a.account_key === key) ||
    enabledGoogleContactsAccounts(db).some((a) => a.account_key === key) ||
    googleDriveAccounts(db).some((a) => a.account_key === key && getSourceConnection(db, a.id).enabled === 1)
  );
}
export async function disconnectSource(
  db: Db,
  source: unknown,
  mode: unknown,
  ports: RetentionPorts,
  accountId?: string,
): Promise<RetentionResult> {
  requireSource(isMigratedSource(source), 'invalid-retention-source');
  requireSource(isRetentionMode(mode), 'retention-choice-required');
  return retrySourceRetention(db, acceptSourceRetention(db, [source], mode, accountId), ports);
}

/** All group members commit before any cancellation or credential release. */
export async function disconnectSources(
  db: Db,
  sources: readonly unknown[],
  mode: unknown,
  ports: RetentionPorts,
  target?: RetentionTarget,
): Promise<RetentionResult> {
  requireSource(sources.length > 0 && sources.every(isMigratedSource), 'invalid-retention-source');
  requireSource(isRetentionMode(mode), 'retention-choice-required');
  return retrySourceRetention(db, acceptSourceRetention(db, sources as MigratedSource[], mode, target), ports);
}

/** Delete what a disconnected source retained, without reconnecting or contacting it. */
export async function deleteRetainedSourceData(
  db: Db,
  source: unknown,
  ports: RetentionPorts,
  accountId?: string,
): Promise<RetentionResult> {
  requireSource(isMigratedSource(source), 'invalid-retention-source');
  // Data is only deletable once its own acquisition has stopped. With an
  // account named (Apple Calendar), only THAT account must be disconnected:
  // its siblings may still be importing.
  const accounts = migratedAccounts(db, source).filter((a) => accountId === undefined || a.id === accountId);
  requireSource(accounts.length > 0, 'unknown-account');
  requireSource(!accounts.some((a) => getSourceConnection(db, a.id).enabled), 'disconnect-first');
  return retrySourceRetention(db, acceptSourceRetention(db, [source], 'delete', accountId), ports);
}

const executions = new WeakMap<Db, Map<string, Promise<RetentionResult>>>();
/** Retry carries only an identity. It can never change keep into delete or
 * allocate a new generation; duplicate requests join the same execution. */
export function retrySourceRetention(db: Db, id: string, ports: RetentionPorts): Promise<RetentionResult> {
  let running = executions.get(db);
  if (!running) {
    running = new Map();
    executions.set(db, running);
  }
  const existing = running.get(id);
  if (existing) return existing;
  // Defer execution until it is registered, including synchronous port failures.
  const promise = Promise.resolve()
    .then(() => executeRetention(db, id, ports))
    .finally(() => running!.delete(id));
  running.set(id, promise);
  return promise;
}
async function executeRetention(db: Db, id: string, ports: RetentionPorts): Promise<RetentionResult> {
  const members = retentionOperations(db, id);
  if (!members.length) return { cleanup: 'complete', error: 'operation-unavailable' };
  const failed = new Set<string>();
  const accountKeys = [
    ...new Set(
      members
        .flatMap((op) => op.accountIds)
        .map((accountId) => sourceAccountKey(db, accountId))
        .filter((key): key is string => key !== undefined),
    ),
  ].sort();
  // A Delete leaves no identifier of its accounts in the saved launch location, before anything stops or is removed
  // (complete-uat-ws10-navigation-recovery D7). Keep leaves it: the launch check decides availability.
  const deleting = members
    .filter((op) => op.mode === 'delete' && op.stage !== 'complete')
    .flatMap((op) => op.accountIds);
  if (deleting.length > 0)
    await writeWithoutHolding(db, () => {
      for (const accountId of deleting) clearLaunchLocationNaming(db, { accountId });
    }).catch(() => console.warn('[launch] location not cleared'));
  // Quiesce the entire group before releasing its shared credential.
  for (const op of members) {
    if (op.stage === 'complete') continue;
    try {
      ports.removeScheduled?.(op.source, op.accountIds);
      if (op.allAccounts) await ports.quiesce(op.source);
      else for (const accountId of op.accountIds) await ports.quiesce(op.source, accountId);
    } catch {
      updateRetentionStage(db, op, op.stage, 'quiesce-failed');
      failed.add(op.source);
    }
  }
  for (const op of members) {
    if (op.stage === 'complete' || failed.has(op.source)) continue;
    let stage: RetentionOperation['stage'] = op.stage;
    try {
      if (stage === 'release') {
        // New journal entries prove whether local release completed. A boot
        // replay must not skip preference cleanup on the assumption it did.
        const scope = { accountIds: op.accountIds, allAccounts: op.allAccounts, accountKeys };
        await ports.release(op.source, op.mode, false, scope);
        if (ports.releaseBrowserSession) {
          const keys = op.accountIds.map((id) => sourceAccountKey(db, id)).filter((k): k is string => k !== undefined);
          for (const account of browserAccountsToRelease(db, op.source, keys))
            await ports.releaseBrowserSession(account);
        }
        stage = op.mode === 'keep' ? 'complete' : 'delete';
        updateRetentionStage(db, op, stage);
        await ports.afterRelease?.(op.source, scope).catch(() => {});
      }
      if (stage === 'delete') {
        const result = await runSourceDeletion(db, op.source, ports, op.accountIds);
        if (result.cleanup === 'pending') throw new Error('delete-failed');
        updateRetentionStage(db, op, 'complete');
      }
    } catch {
      // Persist only safe codes, never credential paths or source content.
      updateRetentionStage(db, op, stage, stage === 'release' ? 'release-failed' : 'delete-failed');
      failed.add(op.source);
    }
  }
  return finishRetentionOperation(db, id)
    ? { cleanup: 'complete' }
    : { cleanup: 'pending', error: 'retention-pending' };
}

/** Run (or resume) every journaled deletion stage for one source. */
export async function runSourceDeletion(
  db: Db,
  source: MigratedSource,
  ports: RetentionPorts,
  accountIds = deletingAccounts(db, source),
): Promise<RetentionResult> {
  try {
    for (const accountId of accountIds) {
      if (getSourceConnection(db, accountId).phase === 'deleting') {
        await ports.deleteRecords(source, accountId);
        await ports.cleanupFiles(source, accountId);
        finishSourceAccountDeletion(db, source, accountId);
      }
      // After finish: projections only take work from idle accounts. A source
      // whose derived data must follow keeps its own journal pending until it
      // has (Apple Contacts), and boot adopts that journal if this fails.
      await ports.settle?.(source, accountId);
    }
    return { cleanup: 'complete' };
  } catch {
    const code = 'delete-failed';
    console.error(`[retention] ${source} cleanup pending: ${code}`);
    return { cleanup: 'pending', error: code };
  }
}

/** Boot: finish every deletion a previous launch accepted, before any acquisition starts. */
export async function replaySourceRetention(
  db: Db,
  ports: RetentionPorts,
): Promise<Record<MigratedSource, RetentionResult>> {
  const out = Object.fromEntries(MIGRATED_SOURCES.map((source) => [source, { cleanup: 'complete' }])) as Record<
    MigratedSource,
    RetentionResult
  >;
  adoptRetentionOperations(db);
  const operations = retentionOperations(db);
  for (const id of new Set(operations.map((op) => op.operationId))) {
    const result = await retrySourceRetention(db, id, ports);
    if (result.cleanup === 'pending')
      for (const op of operations.filter((op) => op.operationId === id)) out[op.source] = result;
  }
  return out;
}
