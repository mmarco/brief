/**
 * Apple Mail on source storage (master increment 3): Connect, Cancel, boot
 * resume, the scheduled check, attachment/body drains and the journaled
 * keep/delete Disconnect, moved out of src/main/index.ts (task 11.4). The
 * worker reads Mail's index and files only; imports run one at a time through
 * AppleMailImportQueue.
 */
import { app } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readAppleMailConfig, writeAppleMailConfig } from '../../../connectors/apple-mail/config.js';
import { defaultMailIndexPath, MailNotConfiguredError } from '../../../connectors/apple-mail/path.js';
import { probeMailAccess } from '../../../connectors/apple-mail/permission.js';
import { advanceMailControl, appleMailAccounts, mailControlGeneration } from '../../../db/apple/appleMailAccounts.js';
import { downloadedAppleMailBodies, pendingAppleMailFile } from '../../../db/apple/appleMailFiles.js';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts.js';
import { cleanupAppleMailAccountFiles, cleanupAppleMailFiles } from '../../storage/appleMailFileStore.js';
import { AppleMailImportQueue, type AppleMailImportRequest } from '../../appleMailImportQueue.js';
import { resumeEnabledAppleAccounts } from '../../appleRetentionResume.js';
import { devFixtures } from '../../devFixturePort.js';
import { connectorStateDir, prefsPath, workDomainsFromEnv } from '../../env.js';
import { updatePrefs } from '../../prefs-store.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { storeExecutionKey } from '../../sourceSyncCoordinator.js';
import { SCHEDULED_COMMITTED_PAGES } from '../../sourceWorkBudget.js';
import { retainedAccountRows } from '../retainedAccounts.js';
import { runScheduledCheck, type SourceContext } from '../context.js';
import type { SourceModule } from '../module.js';
import { FULL_DISK_ACCESS_REQUIRED, STORE_IMPORT_CANCELLED, failureRow } from '../status.js';
import { MAIL_NOT_SET_UP } from './status.js';
import { drainFiles } from '../drainFiles.js';

const mailFixtureOn = (): boolean => devFixtures()?.appleMailOn() ?? false;

/**
 * Resolve the Envelope Index path Apple Mail is read from.
 * Precedence (Inc 11):
 *   1. BRIEF_APPLE_MAIL_FIXTURE=1 → the fixture sentinel.
 *   2. BRIEF_APPLE_MAIL_INDEX_PATH env override (dev/debug).
 *   3. defaultMailIndexPath(homedir()) — globs ~/Library/Mail/V<N>/MailData/.
 *      Throws MailNotConfiguredError when Mail.app has never run.
 */
function resolveMailIndexPath(): string {
  if (mailFixtureOn()) return '<apple-mail-fixture>';
  const override = process.env.BRIEF_APPLE_MAIL_INDEX_PATH;
  if (override) return override;
  return defaultMailIndexPath(homedir());
}

/** The Envelope Index the worker opens: the user's own, or the dev fixture written once under userData. */
async function prepareAppleMailIndex(): Promise<string> {
  const fixtures = devFixtures();
  if (!fixtures?.appleMailOn()) return resolveMailIndexPath();
  return fixtures.appleMailIndex(join(app.getPath('userData'), 'fixtures', 'apple-mail'));
}

/** One scheduled check covers every account of the store, under the store's one execution key (shared with the coordinator). */
const STORE_CHECKS = storeExecutionKey('apple-mail');

export function createAppleMailSource(ctx: SourceContext) {
  const { runs, setStatus } = ctx;
  const accounts = () => (ctx.db ? appleMailAccounts(ctx.db) : []);
  const anyEnabled = (): boolean => accounts().some((a) => getSourceConnection(ctx.db!, a.id).enabled);
  const filesRoot = (): string => join(app.getPath('userData'), 'source-files', 'apple-mail');

  /** Remove private copies whose record or window went away; a Disconnect's deletion is the shared path's. */
  async function cleanupFiles(): Promise<void> {
    if (ctx.db) await cleanupAppleMailFiles(ctx.db, filesRoot());
  }

  async function performBackfill({ activate, days }: AppleMailImportRequest, signal: AbortSignal): Promise<void> {
    const db = ctx.db;
    if (!db) throw new Error('DB not open');
    const controlGeneration = activate ? advanceMailControl(db) : mailControlGeneration(db);
    const mailIndexPath = await prepareAppleMailIndex();
    signal.throwIfAborted();
    await ctx.backfill(
      {
        kind: 'apple-mail',
        mailIndexPath,
        backfillDays: days,
        workDomains: workDomainsFromEnv(),
        sourceModel: { activate, controlGeneration, step: 'metadata' },
      },
      signal,
    );
    signal.throwIfAborted();
    await cleanupFiles();
    signal.throwIfAborted();
    setStatus('apple-mail', 'connected');
    drainFilesAfterWalk(mailIndexPath, days, controlGeneration);
  }
  const imports = new AppleMailImportQueue(performBackfill);
  const runBackfill = (
    activate: boolean,
    days = readAppleMailConfig(connectorStateDir()).backfillDays,
    enqueue = false,
  ): Promise<void> => imports.run({ activate, days }, enqueue);

  /** Download attachments and hydrate bodies one job at a time, while the drain makes progress. */
  function runFileBatches(mailIndexPath: string, days: number, controlGeneration: number): Promise<void> {
    return drainFiles(ctx, {
      key: 'apple-mail:files',
      label: 'apple-mail',
      tolerateFailures: true,
      remaining: () => {
        const db = ctx.db;
        if (!db) return '';
        return appleMailAccounts(db)
          .filter((account) => getSourceConnection(db, account.id).enabled)
          .map((account) => [
            pendingAppleMailFile(db, account.id)?.id ?? '',
            downloadedAppleMailBodies(db, account.id)[Symbol.iterator]().next().value ?? '',
          ])
          .filter(([file, body]) => file || body)
          .map(([file, body]) => `${file}:${body}`)
          .join('|');
      },
      batch: async (signal) => {
        await ctx.backfill(
          {
            kind: 'apple-mail',
            mailIndexPath,
            backfillDays: days,
            workDomains: workDomainsFromEnv(),
            sourceModel: { activate: false, controlGeneration, step: 'files', maxFileJobs: 1 },
          },
          signal,
          'boot',
        );
      },
    });
  }
  function drainFilesAfterWalk(mailIndexPath: string, days: number, controlGeneration: number): void {
    void runFileBatches(mailIndexPath, days, controlGeneration).catch((error) =>
      console.warn('[apple-mail] file drain failed', describeSyncError(error)),
    );
  }

  /** Content's Retry on a file: drain again with the current window and control generation. */
  function retryFiles(): void {
    void prepareAppleMailIndex()
      .then((path) =>
        runFileBatches(path, readAppleMailConfig(connectorStateDir()).backfillDays, mailControlGeneration(ctx.db!)),
      )
      .catch((e) => {
        const row = failureRow(e, String(e));
        setStatus('apple-mail', row.status, row.message);
      });
  }

  const module: SourceModule = {
    kind: 'apple-mail',
    boot: 'planned',
    scheduledKey: () => STORE_CHECKS,

    /** Shares the full_disk_access TCC bucket with Notes and iMessage. The fixture skips the FDA probe. */
    async connect(options) {
      const id = 'apple-mail';
      const stateDir = connectorStateDir();
      const backfillDays = options?.backfillDays ?? readAppleMailConfig(stateDir).backfillDays;
      writeAppleMailConfig(stateDir, { backfillDays });
      let mailIndexPath: string;
      try {
        mailIndexPath = resolveMailIndexPath();
      } catch (err) {
        if (err instanceof MailNotConfiguredError) return setStatus(id, 'error', err.message);
        throw err;
      }
      if (!mailFixtureOn()) {
        const access = probeMailAccess({ mailIndexPath });
        if (access === 'mail-not-set-up') return setStatus(id, 'error', MAIL_NOT_SET_UP);
        if (access === 'permission-denied') {
          updatePrefs(prefsPath(), { permissions: { full_disk_access: 'denied' } });
          return setStatus(id, 'permission-denied', FULL_DISK_ACCESS_REQUIRED);
        }
      }
      try {
        await runBackfill(true, readAppleMailConfig(stateDir).backfillDays);
        updatePrefs(prefsPath(), { permissions: { full_disk_access: 'granted' } });
        return setStatus(id, 'connected');
      } catch (err) {
        const row = failureRow(err, (err as Error).message);
        if (row.status === 'permission-denied')
          updatePrefs(prefsPath(), { permissions: { full_disk_access: 'denied' } });
        return setStatus(id, row.status, row.message);
      }
    },

    /** Like Notes: a cancelled import leaves no enabled account for the scheduler to resume. */
    cancel() {
      const db = ctx.db;
      if (db) {
        advanceMailControl(db);
        for (const a of appleMailAccounts(db))
          if (getSourceConnection(db, a.id).enabled) setSourceEnabled(db, a.id, false);
      }
      void ctx.stopScheduled(STORE_CHECKS);
      imports.cancel();
      runs.abort('apple-mail:files');
      return setStatus('apple-mail', 'not-connected', STORE_IMPORT_CANCELLED);
    },

    /** Boot: only explicitly enabled accounts resume; a saved window or an FDA grant alone never activates the importer. */
    async resume() {
      if (!ctx.db || !anyEnabled()) return;
      try {
        await runBackfill(false);
      } catch (e) {
        const row = failureRow(e, String(e));
        setStatus('apple-mail', row.status, row.message);
      }
    },

    runScheduled(_accountId, _generation, executionKey) {
      return runScheduledCheck(ctx, executionKey, async (signal) => {
        const db = ctx.db;
        if (!db) throw new Error('DB not open');
        const mailIndexPath = await prepareAppleMailIndex();
        const backfillDays = readAppleMailConfig(connectorStateDir()).backfillDays;
        const controlGeneration = mailControlGeneration(db);
        const result = await ctx.backfill(
          {
            kind: 'apple-mail',
            mailIndexPath,
            backfillDays,
            workDomains: workDomainsFromEnv(),
            sourceModel: { activate: false, controlGeneration, step: 'metadata' },
          },
          signal,
          'automatic',
          SCHEDULED_COMMITTED_PAGES,
        );
        // Body hydration opens its own source operation; draining between slices of
        // an unfinished metadata walk would interleave it with the walk.
        if (!result.yielded) drainFilesAfterWalk(mailIndexPath, backfillDays, controlGeneration);
        return {
          state: result.yielded ? 'yielded' : 'completed',
          ...(result.accountOutcomes ? { accountOutcomes: result.accountOutcomes } : {}),
        };
      });
    },

    // A copy removal that failed earlier (a record a narrowed window dropped) is retried even while Mail stays disconnected.
    afterReplay: () => cleanupFiles(),

    async stop() {
      imports.cancel();
      await imports.pending?.catch(() => undefined);
    },

    retention: {
      async quiesce() {
        await ctx.stopScheduled(STORE_CHECKS);
        imports.cancel();
        runs.abort('apple-mail:files');
        await imports.pending?.catch(() => undefined);
        await runs.settle('apple-mail:files');
      },
      release() {
        /* No credential; a macOS grant is the user's to revoke. */
      },
      async cleanupFiles(accountId) {
        const db = ctx.db;
        if (!db) throw new Error('DB not open');
        await cleanupAppleMailAccountFiles(db, filesRoot(), accountId);
      },
      // The accounts not named keep importing.
      afterDisconnect() {
        if (ctx.db)
          resumeEnabledAppleAccounts(
            ctx.db,
            'apple-mail',
            () => runBackfill(false, undefined, true),
            (error) => {
              const row = failureRow(error, String(error));
              setStatus('apple-mail', row.status, row.message);
            },
          );
      },
    },
    statusExtras: (facts) =>
      ctx.db
        ? {
            retainedAccounts: retainedAccountRows(
              ctx.db,
              appleMailAccounts(ctx.db).map((a) => ({ id: a.id, label: a.authority })),
              facts,
            ),
          }
        : {},
  };

  return { module, retryFiles };
}
