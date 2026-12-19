import { gmailWindowDays } from '../../../connectors/gmail/config.js';
import { activateGmail, finishGmailImport } from '../../../db/gmail/gmailAccounts.js';
import { downloadedGmailBodies, gmailCleanupPage, pendingGmailFile } from '../../../db/gmail/gmailFiles.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { cleanupGmailFiles } from '../../storage/gmailFileStore.js';
import { connectorStateDir, sourceFilesRoot, workDomainsFromEnv } from '../../env.js';
import { describeSyncError, logDrainEnd } from '../../sourceSyncErrors.js';
import { drainFiles } from '../drainFiles.js';
import { gmailReadsHeld } from '../../../shared/node/gmailReadHold.js';
import type { SourceModule } from '../module.js';
import type { GoogleShared, GoogleSourceBehavior, RunAccount } from './shared.js';
import { filesSlot, type GoogleBehaviorContext } from './model.js';
import { browserRunStopped, gmailBrowserState } from './browserGmail.js';

/**
 * The file drain (add-browser-session-sources task 4.4, 4.5): each batch reads the raw messages in the account's page.
 * It runs only while the account's browser state is `connected`.
 */
function runGmailFileBatches(shared: GoogleBehaviorContext, account: RunAccount): Promise<void> {
  const ctx = shared.ctx;
  const connected = (): boolean => !!ctx.db && gmailBrowserState(ctx.db, account.key) === 'connected';
  return drainFiles(ctx, {
    key: filesSlot(account.id),
    label: 'gmail',
    tolerateFailures: true,
    remaining: () => {
      const db = ctx.db;
      if (!db) return '';
      const file = pendingGmailFile(db, account.id)?.id ?? '',
        body = downloadedGmailBodies(db, account.id)[Symbol.iterator]().next().value ?? '';
      return file || body ? `${file}:${body}` : '';
    },
    ready: () =>
      connected() &&
      !!shared.browser &&
      getSourceConnection(ctx.db!, account.id).enabled === 1 &&
      getSourceConnection(ctx.db!, account.id).generation === account.generation &&
      !gmailReadsHeld(account.id),
    batch: async (signal) => {
      if (!connected() || !shared.browser) return;
      const browser = await shared.browser.spec(account.key);
      await ctx.backfill(
        {
          kind: 'gmail',
          step: 'files',
          maxFileJobs: 1,
          sourceAccount: account,
          browser,
          workDomains: workDomainsFromEnv(),
        },
        signal,
        'boot',
      );
    },
  });
}

/** Content's Retry drains only the named account and joins an active drain. */
export function retryGmailFiles(shared: GoogleShared, accountId: string): void {
  const db = shared.ctx.db;
  if (!db || shared.ctx.runs.running(filesSlot(accountId))) return;
  const account = getSourceAccount(db, accountId);
  if (account.source === 'gmail' && getSourceConnection(db, accountId).enabled === 1)
    void runGmailFileBatches(shared, shared.runAccount(account));
}

function gmailBehavior(): GoogleSourceBehavior {
  return {
    activate: (_db, key) =>
      activateGmail(_db, key, Date.now() - gmailWindowDays(connectorStateDir(), key) * 86_400_000),
    run: (ctx, account, browser, signal) =>
      ctx.backfill(
        {
          kind: 'gmail',
          step: 'metadata',
          sourceAccount: account,
          browser,
          workDomains: workDomainsFromEnv(),
          backfillDays: gmailWindowDays(connectorStateDir(), account.key),
        },
        signal,
      ),
    starting: (coordinator, _db, account) => {
      void runGmailFileBatches(coordinator, account).catch((error) => logDrainEnd('gmail', error));
    },
    completed: (coordinator, db, account, result) => {
      void runGmailFileBatches(coordinator, account).catch((error) => logDrainEnd('gmail', error));
      if (!result.yielded) finishGmailImport(db, account.id);
    },
    scheduled: (coordinator, db, account, result) => {
      if (result.state !== 'completed' && result.state !== 'yielded') return;
      void runGmailFileBatches(coordinator, account).catch((error) => logDrainEnd('gmail', error));
      // A Disconnect/Reimport during the run must not finish or retire it.
      const current = getSourceConnection(db, account.id);
      if (result.state === 'completed' && current.enabled && current.generation === account.generation)
        finishGmailImport(db, account.id);
    },
    failure: (coordinator, key, err) => {
      // The run is over: the row keeps no note of its own (make-source-imports-resilient 4.4, D10). A lost session or
      // a changed web app (D7) shows as the account's browser state with Reconnect. Any other failure shows from the
      // outcome that the run recorded on the schedule row, until a later page commits. Only the safe code is logged.
      if (
        !browserRunStopped('gmail', err, () => (coordinator.ctx.db ? gmailBrowserState(coordinator.ctx.db, key) : null))
      )
        console.error('[gmail] failure:', describeSyncError(err));
      coordinator.mark('gmail', key, null);
    },
  };
}

/** Gmail owns the live row release for every member of one Google account group. */
export function createGmailSource(shared: GoogleShared): SourceModule {
  shared.register('gmail', gmailBehavior());
  return {
    kind: 'gmail',
    connect: (options) => shared.connect('gmail', options),
    cancel: (accountId) => shared.cancel('gmail', accountId),
    resume: () => shared.resume('gmail'),
    boot: 'detached',
    runScheduled: (accountId, generation, executionKey) =>
      shared.runScheduledGoogleSource(accountId, generation, 'gmail', executionKey),
    retention: {
      quiesce: shared.quiesce('gmail'),
      release(mode, _replay, scope) {
        shared.releaseGmail(mode, scope.accountKeys);
      },
      async cleanupFiles(accountId) {
        const db = shared.ctx.db;
        if (!db) throw new Error('DB not open');
        await cleanupGmailFiles(db, sourceFilesRoot('gmail'), accountId);
        if (gmailCleanupPage(db, accountId).length) throw new Error('file-cleanup-pending');
      },
    },
    statusExtras: (facts) => ({ accounts: shared.accountRows('gmail', facts) }),
  };
}
