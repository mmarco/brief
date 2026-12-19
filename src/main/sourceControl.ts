import { isChatSource } from '../shared/web/chat';
import { retainedAccountRows } from './sources/retainedAccounts';
import { accountImporting } from '../db/source/accountImporting.js';
import { MICROSOFT_SOURCES } from '../shared/web/microsoft';
import { SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS } from '../shared/web/sourceDescriptors';
import { listSourceSyncHealth } from '../db/source/sourceSyncSchedule';
import { SOURCE_SYNC_LANE } from './sourceSyncScheduler';
import { sourceSyncBase } from '../db/source/sourceSyncStatus';
import { sourceSetAsideList } from '../db/source/sourceSetAsideReads';
/**
 * The source operations Settings reaches through src/main/ipc/sources.ts
 * (status rows, sync status, Connect, Cancel, the keep/delete Disconnect and
 * deleting retained data), plus boot's retention replay and the execution key
 * scheduled checks run under. Moved out of index.ts (task 15.1). It holds no
 * persistent state of its own: the database, connector rows and scheduled
 * runs are main's. Short-lived Connect epochs fence delayed permission
 * responses even after a Disconnect's durable journal has completed.
 */
import { retentionOperations, requireNoRetentionConflict } from '../db/source/sourceRetentionOperations';
import type { Db } from '../db/index.js';
import type { SourceStatusFacts, WhatsappHistory } from '../shared/web/sourceStatusMetadata';
import type { RetrievalClient } from './workers/retrieval-client';
import {
  connectedWhatsappAccount,
  getSourceAccount,
  getSourceConnection,
  googleDriveAccountId,
  sourceAccountGenerations,
  sourceAccountIds,
  sourceAccountKey,
} from '../db/source/sourceAccounts.js';
import { googleKeyOfAccount, isGoogleSource } from '../db/google/googleAccounts.js';
import { removeInboxAccountState } from '../db/inbox/inboxRetention.js';
import {
  isMigratedSource,
  migratedAccounts,
  MIGRATED_SOURCES,
  removeSourceRecords,
  retainedSourceData,
  sourceDeletionPending,
  type MigratedSource,
  type RetentionMode,
} from '../db/source/sourceRetention.js';
import type { SourceKind } from '../source/contract.js';
import type { ConnectorState } from '../shared/web/types.js';
import type { SourceSyncSnapshot } from '../shared/web/sourceSyncStatus.js';
import type { BackfillClient } from './workers/backfill-client.js';
import type { SourceOperations } from './ipc/sources.js';
import {
  deleteRetainedSourceData,
  disconnectSource,
  disconnectSources,
  replaySourceRetention,
  retrySourceRetention,
  type RetentionPorts,
} from './sourceRetention.js';
import type { SourceSyncCoordinator } from './sourceSyncCoordinator.js';
import { runRecordPurgePages, type RecordPurgeStatus } from '../db/source/sourceRecordPurge.js';
import {
  acceptRecordPurge,
  replayRecordPurges,
  retryRecordPurgeJob,
  runRecordPurge,
  settleReleasedPurges,
  type RecordPurgePorts,
} from './recordPurge.js';
import type {
  RecordDeletePreview,
  RecordPurgeJob,
  SourceEvidencePurge,
  SourceVersionBackfillStatus,
} from '../shared/web/sourceLifecycle.js';
import {
  BACKFILL_PAGE_LIMIT,
  backfillSourceVersionsPageRetrying,
  sourceVersionBackfillStatus,
} from '../db/source/sourceVersionBackfill.js';
import { pauseBetweenPages, runSourceVersionUpgrade } from './sourceVersionUpgrade.js';
import { renormalizeStoredMailPage, RENORMALIZE_PAGE_LIMIT } from '../db/source/sourceRenormalization.js';

/** The pause between stored-mail normalization pages (native-email-rendering D10). */
const RENORMALIZE_PAGE_PAUSE_MS = 250;
import { RETRIEVAL_REPOSITORIES } from '../db/source/sourceRetrieval.js';
import type { SourceSyncScheduler } from './sourceSyncScheduler.js';
import { CLEANUP_PENDING_MSG, settleBounded, type SourceContext } from './sources/context.js';
import type { SourceModule } from './sources/module.js';
import { SOURCE_FACTS, isSourceKind, retentionPortsFor } from './sources/registry.js';
import { appleImportAllowed, isAppleSource } from './browser-session/appleUpgrade.js';
import { BROWSER_APPLE_SOURCES } from '../shared/web/browserSession.js';

// Increment 6/8/9/11/12 — connector state surface. Order matches Settings UI, a
// human choice; tests/sourceRegistries.test.ts fails until a new kind is placed.
export const CONNECTOR_IDS: readonly SourceKind[] = [...SOURCE_DESCRIPTOR_KINDS].sort(
  (a, b) => SOURCE_DESCRIPTORS[a].settingsPosition - SOURCE_DESCRIPTORS[b].settingsPosition,
);

export interface SourceControlDeps {
  verification?: Pick<import('./browser-session/verificationRuntime').VerificationRuntime, 'check' | 'evidence'>;
  verificationFor?(
    source: SourceKind,
    accountKey: string,
    accountId: string,
  ): NonNullable<ConnectorState['accounts']>[number]['verification'];
  ctx: SourceContext;
  modules: Record<SourceKind, SourceModule>;
  coordinator: SourceSyncCoordinator;
  scheduler(): SourceSyncScheduler | null;
  backfillClient(): BackfillClient;
  chatFilesRoot?(): string;
  deleteMedia?(source: SourceKind, account: string): Promise<void>;
  quiesceEmailAccount?(accountId: string): Promise<void>;
  deleteEmailAccount?(accountId: string): Promise<void>;
  /** Release the browser session of a disconnected account (src/main/browser-session/disconnect.ts). */
  releaseBrowserSession?: RetentionPorts['releaseBrowserSession'];
  /** An account's records were deleted: storage maintenance returns the space (src/main/storage/storageMaintenance.ts). */
  afterDataDeleted?(): void;
  /** Tell open views an account's data changed (sourceBackfill's coalesced `onSourceDataChanged`). */
  announceSourceChange?(accountId: string, options?: { removal?: boolean }): void;
  /** Tell every window that source evidence was deleted from Brief (`onSourceEvidencePurged`). */
  announceEvidencePurged?(change: SourceEvidencePurge): void;
  /** Main's media owner: Delete from Brief revokes a record's media at acceptance and cleans its derived outputs. */
  recordMedia?: RecordPurgePorts['media'];
  metadata(): Pick<RetrievalClient, 'sourceFacts' | 'syncStatus' | 'whatsappHistory'>;
}

export interface SourceControl {
  operations: SourceOperations;
  /** Boot: finish deletions a previous launch accepted, before any acquisition. */
  replayRetention(): Promise<void>;
  /** The execution key a source's scheduled checks run under (SourceModule.scheduledKey). */
  scheduledKey(source: string, accountId: string): string;
  /**
   * Accept Delete from Brief for a previewed record (the one acceptance owner: every window drops its evidence at
   * once), then run the job in the background. Rejects `stale-delete-preview` when the record changed.
   */
  acceptRecordPurge(preview: Pick<RecordDeletePreview, 'recordId' | 'token'>): Promise<RecordPurgeJob>;
  /** Run an accepted Delete from Brief job to completion, or to its honest pending/failed status. */
  runRecordPurge(jobId: string): Promise<RecordPurgeStatus | null>;
  /** Retry a failed Delete from Brief job by its identity. */
  retryRecordPurge(jobId: string): Promise<RecordPurgeStatus | null>;
  /** Boot: resume every Delete from Brief job a previous launch accepted. */
  replayRecordPurges(): Promise<void>;
  /**
   * Boot: run the bounded upgrade of existing data (plan section 8) to completion, one worker page at a time; never
   * awaited by boot. Resolves with its final progress, or null when no profile is open.
   */
  upgradeSourceVersions(): Promise<SourceVersionBackfillStatus | null>;
}

const isMicrosoftSource = (source: string): boolean => (MICROSOFT_SOURCES as readonly string[]).includes(source);
/** A Microsoft Disconnect or deletion names one Microsoft account, as a Google one does: never all of them at once. */
function requireMicrosoftAccount(source: string, accountId: string | undefined): void {
  if (isMicrosoftSource(source) && accountId === undefined) throw new Error('account-required');
}

export function createSourceControl({
  ctx,
  modules: SOURCE_MODULES,
  coordinator,
  scheduler,
  backfillClient,
  metadata,
  deleteMedia,
  afterDataDeleted,
  announceSourceChange,
  announceEvidencePurged,
  recordMedia,
  chatFilesRoot,
  quiesceEmailAccount,
  deleteEmailAccount,
  releaseBrowserSession,
  verification,
  verificationFor,
}: SourceControlDeps): SourceControl {
  const { connectorStatus, setStatus, scheduledAborts, scheduledSettlements } = ctx;
  const db = (): Db | undefined => ctx.db;
  const sessionStart = Date.now();
  const connectEpoch = new Map<SourceKind, number>();

  function scheduledKey(source: string, accountId: string): string {
    return (
      (isSourceKind(source) ? SOURCE_MODULES[source].scheduledKey?.(accountId) : undefined) ?? `${source}:${accountId}`
    );
  }

  /**
   * What main supplies to src/main/sourceRetention.ts; each source's own part comes from its module.
   * Two stages announce besides the end (refactoring-roadmap-2026-10 D6: coverage re-reads on events),
   * per account to open views (Inbox, Chat, Content lists) and as a status hint (coverage, Settings):
   * the accepted operation (its accounts stop importing, and a deleting one leaves Content at once) and
   * each account's deleted records, which a long delete would otherwise leave on screen until it ends.
   */
  function retentionPorts(): RetentionPorts {
    return retentionPortsFor(SOURCE_MODULES, {
      ...(releaseBrowserSession ? { releaseBrowserSession } : {}),
      removeScheduled(source, accountIds) {
        connectEpoch.set(source, (connectEpoch.get(source) ?? 0) + 1);
        for (const id of accountIds) {
          const key = scheduledKey(source, id);
          coordinator.remove(key);
          scheduler()?.remove(key);
          announceSourceChange?.(id, { removal: true });
        }
        // An accepted account Delete denies its evidence from now on: every window drops what it has loaded.
        const open = db();
        const deleting = open ? accountIds.filter((id) => getSourceConnection(open, id).phase === 'deleting') : [];
        if (deleting.length) announceEvidencePurged?.({ recordIds: [], accountIds: deleting });
        ctx.statusChanged?.();
      },
      async quiesceScheduled(source, accountId) {
        const open = db();
        const ids = accountId ? [accountId] : open ? sourceAccountIds(open, source) : [];
        if (source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail')
          for (const id of ids) await quiesceEmailAccount?.(id);
        for (const id of ids) scheduledAborts.get(scheduledKey(source, id))?.abort();
        for (const id of ids) await settleBounded(scheduledSettlements.get(scheduledKey(source, id)) ?? null);
      },
      async afterRelease(source, scope) {
        const open = db();
        // A store released by Keep (or Delete) settles the purges that waited on it now, not at the next launch.
        if (open) await settleReleasedPurges(open, source, scope, recordPurgePorts());
      },
      async deleteRecords(source, accountId) {
        const open = db();
        if (!open) throw new Error('DB not open');
        await deleteMedia?.(source, accountId);
        if (source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail')
          await deleteEmailAccount?.(accountId);
        if (process.env.BRIEF_BACKFILL_IN_PROCESS === '1') {
          // The worker's delete-source-data stage, in process: Inbox state first, for every source.
          await removeInboxAccountState(open, accountId);
          if (isChatSource(source) && chatFilesRoot)
            await backfillClient().chatDraftFiles({ action: 'delete-account', accountId }, chatFilesRoot());
          removeSourceRecords(open, source, accountId);
        } else await backfillClient().deleteSourceData(source, accountId);
        afterDataDeleted?.();
        announceSourceChange?.(accountId, { removal: true });
        ctx.statusChanged?.();
      },
    });
  }
  /**
   * Delete from Brief (retain-deleted-source-records): the worker runs the job's pages, each source's own module
   * removes the journaled copies (the same `cleanupFiles` account deletion uses), and open views re-read.
   */
  function recordPurgePorts(): RecordPurgePorts {
    return {
      runPages: async (jobId, options) => {
        const open = db();
        if (!open) throw new Error('DB not open');
        return process.env.BRIEF_BACKFILL_IN_PROCESS === '1'
          ? runRecordPurgePages(open, jobId, options)
          : backfillClient().purgeSourceRecords(jobId, options);
      },
      cleanupFiles: async (source, accountId) => {
        if (isMigratedSource(source)) await SOURCE_MODULES[source].retention.cleanupFiles(accountId);
      },
      announce: (accountId) => {
        afterDataDeleted?.();
        announceSourceChange?.(accountId);
        ctx.statusChanged?.();
      },
      ...(announceEvidencePurged ? { invalidateEvidence: announceEvidencePurged } : {}),
      ...(recordMedia ? { media: recordMedia } : {}),
    };
  }
  async function acceptPurge(preview: Pick<RecordDeletePreview, 'recordId' | 'token'>): Promise<RecordPurgeJob> {
    const open = db();
    if (!open) throw new Error('DB not open');
    return acceptRecordPurge(open, preview, recordPurgePorts());
  }
  async function runPurge(jobId: string): Promise<RecordPurgeStatus | null> {
    const open = db();
    if (!open) throw new Error('DB not open');
    return runRecordPurge(open, jobId, recordPurgePorts());
  }
  async function retryPurge(jobId: string): Promise<RecordPurgeStatus | null> {
    const open = db();
    if (!open) throw new Error('DB not open');
    return retryRecordPurgeJob(open, jobId, recordPurgePorts());
  }
  async function replayPurges(): Promise<void> {
    const open = db();
    if (!open) return;
    await replayRecordPurges(open, recordPurgePorts());
  }
  async function upgradeVersions(): Promise<SourceVersionBackfillStatus | null> {
    const open = db();
    if (!open) return null;
    const inProcess = process.env.BRIEF_BACKFILL_IN_PROCESS === '1';
    const status = await runSourceVersionUpgrade({
      runPage: async () =>
        inProcess
          ? {
              ...(await backfillSourceVersionsPageRetrying(open, BACKFILL_PAGE_LIMIT)),
              status: sourceVersionBackfillStatus(open),
            }
          : backfillClient().backfillSourceVersions(),
      pause: pauseBetweenPages,
    });
    // Then the stored-mail normalization sweep (native-email-rendering D10): its `normalized` versions follow the
    // records' acquired ones, and it resumes at the next launch the same way.
    if (status) {
      try {
        let changed = 0;
        for (;;) {
          const page = inProcess
            ? renormalizeStoredMailPage(open, RETRIEVAL_REPOSITORIES, RENORMALIZE_PAGE_LIMIT)
            : await backfillClient().renormalizeMail();
          changed += page.changed;
          if (page.done) break;
          // Longer than the version upgrade's pause: each page converts HTML under the write lock, and opens and
          // imports go first between pages (code review).
          await new Promise((resolve) => setTimeout(resolve, RENORMALIZE_PAGE_PAUSE_MS));
        }
        if (changed) console.log(`[renormalize] stored mail normalized again: ${changed} changed`);
      } catch (error) {
        // Resumes from its durable cursor at the next launch.
        console.warn('[renormalize] paused:', error instanceof Error ? error.message : 'unknown');
      }
    }
    return status;
  }

  /** A source row's retained data, pending deletion, signed-in account and per-account rows. */
  function sourceStatus(source: MigratedSource, facts?: SourceStatusFacts): Partial<ConnectorState> {
    const open = db();
    if (!open) return {};
    const module = SOURCE_MODULES[source];
    const account = module.accountLabel?.();
    const stored = migratedAccounts(open, source);
    const device = source === 'imessage' || source === 'apple-contacts';
    const extras = module.statusExtras?.(facts);
    const retained =
      device && stored.length
        ? retainedAccountRows(
            open,
            stored.map((a) => ({
              id: a.id,
              label: a.label || (source === 'imessage' ? 'Messages on this Mac' : 'Contacts on this Mac'),
            })),
            facts,
          )
        : extras?.retainedAccounts;
    return {
      pendingRetention: retentionOperations(open)
        .filter((op) => op.source === source)
        .map((op) => ({
          operationId: op.operationId,
          mode: op.mode,
          accountIds: op.accountIds,
          errorCode: op.errorCode,
        })),
      retainedData: facts ? stored.some((a) => (facts[a.id]?.liveRecords ?? 0) > 0) : retainedSourceData(open, source),
      cleanup: sourceDeletionPending(open, source) ? 'pending' : null,
      ...(account ? { account } : {}),
      ...extras,
      ...(retained
        ? {
            retainedAccounts: retained.map((row) => {
              const key = stored.find((a) => a.id === row.id)?.account_key;
              return key ? { ...row, key } : row;
            }),
          }
        : {}),
    };
  }
  /** A row stays connected while any account of its source still imports (Apple Calendar, Mail and Notes name one account). */
  function settledStatus(source: MigratedSource, message?: string): ConnectorState {
    const open = db();
    const imports = !!open && migratedAccounts(open, source).some((a) => getSourceConnection(open, a.id).enabled);
    return setStatus(source, imports ? 'connected' : 'not-connected', message);
  }
  /**
   * Disconnect a source, keeping or deleting imported data. No choice, no
   * deletion. Sources sharing one credential (SOURCE_FACTS group) disconnect
   * together; a source with several accounts may name one, and the others keep
   * importing.
   */
  /** The Apple Account of an Apple source's Disconnect: the named account's key, else the source's 1 account's. */
  function appleGroupKey(open: Db, source: MigratedSource, accountId?: string): string | undefined {
    if (accountId !== undefined) return sourceAccountKey(open, accountId);
    return migratedAccounts(open, source).find((a) => getSourceConnection(open, a.id).enabled)?.account_key;
  }
  async function disconnectSourceNow(
    source: MigratedSource,
    retention: unknown,
    accountId?: string,
  ): Promise<ConnectorState> {
    const open = db();
    if (!open) throw new Error('DB not open');
    if (retention !== 'keep' && retention !== 'delete')
      throw new Error('Choose whether to keep or delete imported data before disconnecting.');
    const mode: RetentionMode = retention;
    requireMicrosoftAccount(source, accountId);
    // The Apple sources disconnect as 1 group: 1 Apple connection (D12).
    const group = isAppleSource(source) ? BROWSER_APPLE_SOURCES : SOURCE_FACTS[source].group;
    // The Google group is one Google account's connected sources: the account is
    // required, so a Disconnect can never reach every Google account at once. The Apple group has 1 account: its
    // Apple Account, named by any of its sources' accounts.
    const googleKey =
      group.length > 1
        ? isAppleSource(source)
          ? appleGroupKey(open, source, accountId)
          : accountId === undefined
            ? undefined
            : googleKeyOfAccount(open, accountId)
        : undefined;
    if (group.length > 1 && !googleKey) throw new Error('account-required');
    const result =
      group.length > 1
        ? await disconnectSources(open, group, mode, retentionPorts(), { accountKey: googleKey! })
        : await disconnectSource(open, source, mode, retentionPorts(), accountId);
    if (mode === 'keep' && googleKey && group.includes('google-drive')) {
      const drive = googleDriveAccountId(open, googleKey);
      if (drive) await deleteMedia?.('google-drive', drive);
    }
    const pending = result.cleanup === 'pending' ? 'Disconnection is not finished. Retry in Settings.' : undefined;
    for (const member of group) {
      SOURCE_MODULES[member].retention.afterDisconnect?.();
      // A disabled account's import has ended: its entry goes now, and a late report finds none (show-import-progress D2).
      for (const a of migratedAccounts(open, member))
        if (!getSourceConnection(open, a.id).enabled) ctx.importProgress?.clear(member, a.id);
      settledStatus(member, pending);
    }
    // Retention metadata changes even when the connector state stays the same.
    ctx.statusChanged?.();
    return { ...connectorStatus.get(source)!, ...sourceStatus(source), revokeUrl: SOURCE_FACTS[source].revokeUrl };
  }
  async function replayRetention(): Promise<void> {
    const open = db();
    if (!open) return;
    const results = await replaySourceRetention(open, retentionPorts());
    for (const source of MIGRATED_SOURCES)
      if (results[source].cleanup === 'pending')
        settledStatus(source, 'Disconnection is not finished. Retry in Settings.');
    // A replay can finish after the window opened: its final state reaches coverage and Settings now.
    ctx.statusChanged?.();
  }

  /** Each account row carries the set-aside counts of its status facts (make-source-imports-resilient D10). */
  function withAccountFacts(source: SourceKind, state: ConnectorState, facts: SourceStatusFacts): ConnectorState {
    const counts = (id: string) => (id ? facts[id]?.setAside : undefined);
    const accounts = state.accounts?.map((a) => {
      const setAside = counts(a.id);
      const verification = a.id && verificationFor?.(source, a.key, a.id);
      return { ...a, ...(setAside && { setAside }), ...(verification && { verification }) };
    });
    const retainedAccounts = state.retainedAccounts?.map((a) => {
      const setAside = counts(a.id);
      const verification = a.key && a.enabled && verificationFor?.(source, a.key, a.id);
      return { ...a, ...(setAside && { setAside }), ...(verification && { verification }) };
    });
    return {
      ...state,
      ...(accounts ? { accounts } : {}),
      ...(retainedAccounts ? { retainedAccounts } : {}),
    };
  }

  async function connectorStates(): Promise<ConnectorState[]> {
    const facts = await metadata().sourceFacts();
    const open = db();
    if (!open) throw Error('DB not open');
    // A new/reconnected account needs a new snapshot, never an invented zero.
    for (const a of sourceAccountGenerations(open))
      if (!facts[a.id] || facts[a.id]!.generation !== a.generation) throw Error('source-status-unavailable');
    const out: ConnectorState[] = [];
    for (const id of CONNECTOR_IDS) {
      const state = connectorStatus.get(id) ?? { id, status: 'not-connected' as const };
      out.push(withAccountFacts(id, { ...state, ...sourceStatus(id, facts) }, facts));
    }
    return out;
  }

  async function sourceSyncStates(): Promise<SourceSyncSnapshot[]> {
    const open = db();
    if (!open) throw new Error('DB not open');
    const rows = await metadata().syncStatus();
    const counts = new Map(rows.map((row) => [row.accountId, row]));
    return sourceSyncBase(open, Date.now()).map((base) => {
      const row = counts.get(base.accountId);
      if (!row) throw Error('source-status-unavailable');
      const snapshot: SourceSyncSnapshot = { ...row, ...base };
      const transient = scheduler()?.stateFor(base.accountId);
      if (!base.enabled) return snapshot;
      const live: SourceSyncSnapshot = transient ? { ...snapshot, status: transient } : snapshot;
      // The import's in-memory progress rides the same read (show-import-progress D3). Once reading is done and
      // search has caught up, the import is over: its entry goes, and the row folds to its durable line.
      if (ctx.importProgress?.view(base.source, base.accountId)?.readingDone === false)
        ctx.importProgress.reconcile(base.source, base.accountId, accountImporting(open, base.source, base.accountId));
      const evidence = verification?.evidence(base.accountId);
      if (evidence) {
        const denied = base.status === 'permission-required';
        const access = denied
          ? 'denied'
          : base.status === 'unavailable'
            ? 'unavailable'
            : evidence.access === 'pending' && base.lastSuccessAt !== null && base.lastSuccessAt >= sessionStart
              ? 'available'
              : evidence.access;
        live.connection = { ...evidence, access, phase: denied ? 'permission-denied' : evidence.phase };
      }
      const progress = ctx.importProgress?.view(base.source, base.accountId);
      if (progress?.readingDone && live.projectionPending === 0) ctx.importProgress?.clear(base.source, base.accountId);
      else if (progress) live.progress = progress;
      const behind = transient === 'queued' ? scheduler()?.waitingBehind(base.accountId) : null;
      if (behind) live.waitingBehind = behind;
      return live;
    });
  }

  /** Delete what a disconnected source (or one of its accounts) retained; its sibling accounts keep importing. */
  async function deleteRetainedNow(id: string, options?: { accountId?: string }): Promise<ConnectorState> {
    const open = db();
    if (!open) throw new Error('DB not open');
    if (!isMigratedSource(id)) throw new Error(`Unknown connector id: ${id}`);
    requireMicrosoftAccount(id, options?.accountId);
    const result = await deleteRetainedSourceData(open, id, retentionPorts(), options?.accountId);
    // A store-wide source (Apple Mail, Notes) fenced its store to begin: resume the accounts still enabled.
    SOURCE_MODULES[id].retention.afterDisconnect?.();
    const state = {
      ...settledStatus(id, result.cleanup === 'pending' ? CLEANUP_PENDING_MSG : undefined),
      ...sourceStatus(id),
      revokeUrl: SOURCE_FACTS[id].revokeUrl,
    };
    ctx.statusChanged?.();
    return state;
  }

  function disconnectNow(id: string, options?: { retention?: unknown; accountId?: string }): Promise<ConnectorState> {
    if (!isMigratedSource(id)) throw new Error(`Unknown connector id: ${id}`);
    // A missing keep/delete choice never deletes (src/main/sourceRetention.ts).
    return disconnectSourceNow(id, options?.retention, options?.accountId);
  }

  return {
    operations: {
      statuses: connectorStates,
      whatsappHistory: async (): Promise<WhatsappHistory> => {
        const history = await metadata().whatsappHistory();
        const open = db();
        if (!open) throw Error('DB not open');
        return Object.fromEntries(Object.entries(history).filter(([id]) => connectedWhatsappAccount(open, id)));
      },
      retryRead(accountId) {
        const open = db();
        const queue = scheduler();
        if (!open || !queue) return false;
        const health = listSourceSyncHealth(open).find((row) => row.account_id === accountId);
        if (health?.error_code !== 'source-needs-update' || health.blocked_reason !== null) return false;
        const source = getSourceAccount(open, accountId).source;
        if (!queue.stateFor(accountId))
          queue.request({
            accountId,
            executionKey: scheduledKey(source, accountId),
            lane: SOURCE_SYNC_LANE[source],
            generation: health.generation,
            priority: 'manual',
          });
        return true;
      },
      checkConnections: (id) => {
        if (!verification) throw Error('Verification unavailable');
        verification.check(id);
      },
      syncStatus: sourceSyncStates,
      setAside: (accountId) => {
        const open = db();
        if (!open) throw new Error('DB not open');
        return sourceSetAsideList(open, accountId, getSourceAccount(open, accountId).source);
      },
      connect: (id, options) => {
        if (!db()) throw new Error('DB not open');
        if (!isSourceKind(id)) throw new Error(`Unknown connector id: ${id}`);
        const open = db()!;
        // A Google or Microsoft account's pending Disconnect fences that
        // account only; Add Google (or Microsoft) account learns its account
        // at sign-in, where the module checks it (add-multiple-google-accounts,
        // add-microsoft-outlook-mail).
        if (isGoogleSource(id) || isMicrosoftSource(id)) {
          if (options?.accountKey !== undefined) requireNoRetentionConflict(open, id, undefined, options.accountKey);
        } else
          requireNoRetentionConflict(
            open,
            id,
            options?.accountKey === undefined
              ? undefined
              : migratedAccounts(open, id).find((a) => a.account_key === options.accountKey)?.id,
          );
        // An iCloud import of an Apple source starts only after the upgrade removed its earlier local data (D9 step 5).
        if (isAppleSource(id) && !appleImportAllowed(open, id)) throw new Error('apple-removal-pending');
        const epoch = connectEpoch.get(id) ?? 0;
        return SOURCE_MODULES[id].connect({ ...options, isCurrent: () => (connectEpoch.get(id) ?? 0) === epoch });
      },
      cancel: (id, options) => {
        const cancel = isSourceKind(id) ? SOURCE_MODULES[id].cancel : undefined;
        if (!cancel) throw new Error(`cancelConnect: ${id} is not cancellable`);
        return cancel(options?.accountId);
      },
      disconnect: disconnectNow,
      deleteRetained: deleteRetainedNow,
      retryRetention: async (operationId) => {
        const open = db();
        if (!open) throw new Error('DB not open');
        const members = retentionOperations(open, operationId);
        if (!members.length) return 'unavailable';
        const result = await retrySourceRetention(open, operationId, retentionPorts());
        for (const member of members) {
          SOURCE_MODULES[member.source].retention.afterDisconnect?.();
          settledStatus(
            member.source,
            result.cleanup === 'pending' ? 'Disconnection is not finished. Retry in Settings.' : undefined,
          );
        }
        ctx.statusChanged?.();
        return result.cleanup;
      },
    },
    replayRetention,
    scheduledKey,
    acceptRecordPurge: acceptPurge,
    runRecordPurge: runPurge,
    retryRecordPurge: retryPurge,
    replayRecordPurges: replayPurges,
    upgradeSourceVersions: upgradeVersions,
  };
}
