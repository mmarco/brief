/**
 * iMessage on source storage (master increment 4): Connect, boot resume, the
 * scheduled check, attachment copies and the per-source part of the shared
 * keep/delete Disconnect, moved out of src/main/index.ts (task 11.3). An
 * account is the Messages store Brief reads, never an Apple ID; only the
 * store this launch reads ever resumes.
 */
import { app } from 'electron';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { defaultChatDbPath, probeImessageAccess } from '../../../connectors/imessage/permission.js';
import { readImessageConfig, writeImessageConfig } from '../../../connectors/imessage/config.js';
import {
  activateImessage,
  enabledImessageAccounts,
  type ImessageSourceAccount,
} from '../../../db/imessage/imessageAccounts.js';
import { imessageCleanupPage, pendingImessageFile } from '../../../db/imessage/imessageFiles.js';
import { getSourceAccount, getSourceConnection, sourceAccountIds } from '../../../db/source/sourceAccounts.js';
import { listSourceSyncHealth } from '../../../db/source/sourceSyncSchedule.js';
import type { ConnectorState } from '../../../shared/web/types.js';
import { connectorStateDir, helperBinaryOverride, prefsPath, sourceFilesRoot } from '../../env.js';
import { cleanupImessageFiles } from '../../storage/imessageFileStore.js';
import type { ImessageSourceSpec } from '../../imessageSourceDriver.js';
import { imessageStoreKey } from '../../storage/imessageStore.js';
import { updatePrefs } from '../../prefs-store.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { CLEANUP_PENDING_MSG, runScheduledCheck, settleBounded, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import { FULL_DISK_ACCESS_REQUIRED } from '../status.js';
import { MESSAGES_NOT_SET_UP, RECONNECT_STORE, importFailedPermission } from './status.js';
import { drainFiles } from '../drainFiles.js';
import { createImessageSending, type ImessageSendingDeps } from './sending.js';
import { expireImessageLaunchAuthorizations } from '../../../db/imessage/imessageSendAttempts.js';
import { writeWithoutHolding } from '../../../db/writeRetry.js';

/**
 * Resolve the path to the imsg helper binary. Precedence:
 *
 *   1. BRIEF_IMSG_BINARY env var (explicit override; development build only, helperBinaryOverride).
 *   2. BRIEF_IMESSAGE_FIXTURE=1 → seeds/imsg-fixture/imsg-stub.sh
 *      (deterministic JSON-RPC stub for automated tests).
 *   3. Production (app.isPackaged) → <resourcesPath>/imsg/imsg
 *      (electron-builder copies resources/imsg/ into extraResources).
 *   4. Dev → <repoRoot>/resources/imsg/imsg (scripts/install-helper.cjs
 *      downloads + verifies the pinned imsg release into this dir on
 *      every npm install).
 *
 * The bundled binary is signed with Brief's identity (Inc 9 D2) so
 * macOS TCC inherits the parent bundle's FDA grant. PATH lookup is
 * deliberately NOT supported — a stray Homebrew install would have a
 * different TCC identity and the user would have to grant FDA twice.
 */
export function resolveImsgBinaryPath(): string {
  const override = helperBinaryOverride('BRIEF_IMSG_BINARY');
  if (override) return override;
  if (process.env.BRIEF_IMESSAGE_FIXTURE === '1') {
    return resolve(app.getAppPath(), 'seeds', 'imsg-fixture', 'imsg-stub.sh');
  }
  if (app.isPackaged) {
    // electron-builder extraResources copies resources/imsg/ → app's
    // Contents/Resources/imsg/ verbatim, preserving the sibling dylib
    // and resource bundles imsg needs to load.
    return join(process.resourcesPath, 'imsg', 'imsg');
  }
  return resolve(app.getAppPath(), 'resources', 'imsg', 'imsg');
}

/** The chat.db Brief probes and the helper reads (`--db`). */
export function imessageChatDbPath(): string {
  return process.env.BRIEF_CHATDB_PATH ?? defaultChatDbPath(homedir());
}
export function imessageFixtureOn(): boolean {
  return process.env.BRIEF_IMESSAGE_FIXTURE === '1';
}
/** Where attachment originals may be read from; the fixture's are in the repo. */
function imessageAttachmentsRoot(): string {
  if (imessageFixtureOn())
    return process.env.IMSG_STUB_ATTACHMENTS_ROOT ?? resolve(app.getAppPath(), 'seeds', 'imsg-fixture', 'attachments');
  return join(homedir(), 'Library', 'Messages', 'Attachments');
}
/** The key of the one store this launch reads. */
function currentStoreKey(): string {
  return imessageStoreKey(imessageChatDbPath(), imessageFixtureOn());
}
function sourceSpec(account: ImessageSourceAccount, step: NonNullable<ImessageSourceSpec['step']>): ImessageSourceSpec {
  return {
    kind: 'imessage',
    sourceAccount: account,
    binaryPath: resolveImsgBinaryPath(),
    chatDbPath: imessageChatDbPath(),
    attachmentsRoot: imessageAttachmentsRoot(),
    step,
  };
}

export function createImessageSource(
  ctx: SourceContext,
  sendDeps?: Pick<ImessageSendingDeps, 'context' | 'recover' | 'quiesce'>,
) {
  const { runs, connectorStatus, setStatus } = ctx;
  const sending = sendDeps
    ? createImessageSending({
        ...sendDeps,
        accounts: () => (ctx.db ? sourceAccountIds(ctx.db, 'imessage') : []),
        repair: async (highWater) => {
          const db = ctx.db;
          if (!db) return;
          while (await writeWithoutHolding(db, () => expireImessageLaunchAuthorizations(db, highWater, Date.now()))) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
        },
      })
    : undefined;

  /**
   * One iMessage source import (Connect, Reimport, boot resume or a copy retry).
   * At most one at a time; a second request joins the running one.
   */
  function runImport(account: ImessageSourceAccount, days: number): Promise<ConnectorState> {
    {
      const joined = runs.running<ConnectorState>('imessage');
      if (joined) return joined;
    }
    const abort = new AbortController();
    runs.hold('imessage', abort);
    const run = (async (): Promise<ConnectorState> => {
      try {
        await ctx.backfill({ ...sourceSpec(account, 'messages'), backfillDays: days }, abort.signal);
        const db = ctx.db;
        if (abort.signal.aborted || !db)
          return connectorStatus.get('imessage') ?? setStatus('imessage', 'not-connected');
        const current = getSourceConnection(db, account.id);
        if (!current.enabled || current.generation !== account.generation)
          return connectorStatus.get('imessage') ?? setStatus('imessage', 'not-connected');
        const state = setStatus('imessage', 'connected');
        // Messages are browsable now; attachments copy in the background.
        startCopies(account);
        return state;
      } catch (err) {
        if (abort.signal.aborted) return connectorStatus.get('imessage') ?? setStatus('imessage', 'not-connected');
        // No failure text in memory (make-source-imports-resilient D10): the run recorded its outcome on the sync
        // row, and the row and the chat notice read it with the catalog's words. Only a lost permission is a state.
        return importFailedPermission(err)
          ? setStatus('imessage', 'permission-denied', FULL_DISK_ACCESS_REQUIRED)
          : setStatus('imessage', 'connected');
      } finally {
        runs.drop('imessage', abort);
      }
    })();
    return runs.track('imessage', run);
  }

  /** Copy pending attachments of the account, one at a time; never blocks Connect. */
  function startCopies(account: ImessageSourceAccount): void {
    const spec: ImessageSourceSpec = { ...sourceSpec(account, 'files'), maxFileJobs: 1 };
    void drainFiles(ctx, {
      key: 'imessage:files',
      label: 'imessage',
      tolerateFailures: false,
      settleQuietly: true,
      remaining: () => (ctx.db ? pendingImessageFile(ctx.db, account.id)?.id : undefined) ?? '',
      // Each batch also re-checks originals that were unavailable (downloaded from iCloud since).
      atLeastOnce: true,
      batch: async (signal) => {
        await ctx.backfill(spec, signal, 'boot');
      },
    });
  }

  /** The enabled account of the store this launch reads, if any. */
  function currentAccount(): ImessageSourceAccount | null {
    const db = ctx.db;
    if (!db) return null;
    const account = enabledImessageAccounts(db).find((a) => a.account_key === currentStoreKey());
    return account
      ? { id: account.id, key: account.account_key, generation: getSourceConnection(db, account.id).generation }
      : null;
  }

  /** Content's Retry on a copy: drain the current store's pending copies. */
  function retryCopies(): void {
    const account = currentAccount();
    if (account) startCopies(account);
  }

  const module: SourceModule = {
    kind: 'imessage',
    boot: 'planned',
    async afterReplay() {
      void sending?.recover().catch(() => console.warn('[imessage] local send recovery pending'));
    },
    async stop() {
      await sending?.quiesce();
    },

    /**
     * iMessage is the only source that needs the full_disk_access TCC key.
     * Connect and Reimport are the same action: probe access, enable the
     * store's account, and run the source import. The fixture stub reads no
     * chat.db, so fixture mode skips the probe.
     */
    async connect(options) {
      const db = ctx.db;
      if (!db) throw new Error('DB not open');
      const id = 'imessage';
      const stateDir = connectorStateDir();
      const backfillDays = options?.backfillDays ?? readImessageConfig(stateDir).backfillDays;
      writeImessageConfig(stateDir, { backfillDays });
      const fixture = imessageFixtureOn();
      if (!fixture) {
        const access = probeImessageAccess({ chatDbPath: imessageChatDbPath() });
        if (access === 'messages-not-set-up') return setStatus(id, 'error', MESSAGES_NOT_SET_UP);
        if (access === 'permission-denied') {
          updatePrefs(prefsPath(), { permissions: { full_disk_access: 'denied' } });
          return setStatus(id, 'permission-denied', FULL_DISK_ACCESS_REQUIRED);
        }
      }
      if (runs.running('imessage'))
        return {
          id,
          status: connectorStatus.get(id)?.status ?? 'not-connected',
          error: 'An iMessage import is already running',
        };
      let account: ImessageSourceAccount;
      try {
        const now = Date.now();
        account = activateImessage(db, currentStoreKey(), now - backfillDays * 86_400_000, now);
      } catch {
        return setStatus(id, 'not-connected', CLEANUP_PENDING_MSG);
      }
      const state = await runImport(account, backfillDays);
      if (!fixture && state.status === 'connected')
        updatePrefs(prefsPath(), { permissions: { full_disk_access: 'granted' } });
      if (!fixture && state.status === 'permission-denied')
        updatePrefs(prefsPath(), { permissions: { full_disk_access: 'denied' } });
      return state;
    },

    /** Boot: resume the enabled account, but only the store this launch reads. */
    async resume(plan) {
      if (!ctx.db || !plan.includes('imessage')) return;
      const account = currentAccount();
      if (!account) {
        setStatus('imessage', 'not-connected', RECONNECT_STORE);
        return;
      }
      await runImport(account, readImessageConfig(connectorStateDir()).backfillDays);
    },

    runScheduled(accountId, generation, executionKey) {
      return runScheduledCheck(ctx, executionKey, async (signal) => {
        const db = ctx.db;
        if (!db) throw new Error('DB not open');
        const stored = getSourceAccount(db, accountId);
        if (stored.account_key !== currentStoreKey())
          return { state: 'blocked', reason: 'unavailable', errorCode: 'imessage-store-unavailable' };
        const due = listSourceSyncHealth(db).find((row) => row.account_id === accountId)?.reconciliation_due_at;
        const reconciling = due === null || due === undefined || due <= Date.now();
        const account: ImessageSourceAccount = { id: stored.id, key: stored.account_key, generation };
        const result = await ctx.backfill(
          {
            ...sourceSpec(account, 'messages'),
            backfillDays: readImessageConfig(connectorStateDir()).backfillDays,
            ...(reconciling ? { reconcile: true } : {}),
          },
          signal,
          'automatic',
          SCHEDULED_COMMITTED_PAGES,
        );
        const yielded = result.yielded || ('walkComplete' in result && result.walkComplete === false);
        startCopies(account);
        return {
          state: yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
          ...(reconciling ? { reconciliationDueAt: Date.now() + (yielded ? 60_000 : 15 * 60_000) } : {}),
        };
      });
    },

    retention: {
      async quiesce(accountId) {
        runs.abort('imessage');
        runs.abort('imessage:files');
        await settleBounded(runs.running('imessage'));
        await settleBounded(runs.running('imessage:files'));
        await sending?.quiesce(accountId);
      },
      release() {
        /* No credential; a macOS grant is the user's to revoke. */
      },
      async cleanupFiles(accountId) {
        const db = ctx.db;
        if (!db) throw new Error('DB not open');
        await cleanupImessageFiles(db, sourceFilesRoot('imessage'), accountId);
        if (imessageCleanupPage(db, accountId).length) throw new Error('file-cleanup-pending');
      },
    },
  };

  /** A send accepted in this run: its scheduled exact identity checks stop at this source's quiesce and stop. */
  function confirmAccepted(accountId: string, check: () => Promise<boolean>): void {
    sending?.confirmAccepted(accountId, check);
  }

  return { module, retryCopies, confirmAccepted };
}
