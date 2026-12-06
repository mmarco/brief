import { gmailWindowDays } from '../../../connectors/gmail/config.js';
import { hasGoogleScope } from '../../../connectors/gmail/auth.js';
import { activateGmail, finishGmailImport } from '../../../db/gmail/gmailAccounts.js';
import { downloadedGmailBodies, gmailCleanupPage, pendingGmailFile } from '../../../db/gmail/gmailFiles.js';
import { getSourceAccount, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { cleanupGmailFiles } from '../../storage/gmailFileStore.js';
import { connectorStateDir, sourceFilesRoot, workDomainsFromEnv } from '../../env.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { drainFiles } from '../drainFiles.js';
import { gmailReadsHeld } from '../../../shared/node/gmailReadHold.js';
import { gmailFailure } from './status.js';
import { gmailCredentials, gmailFixtureMode, gogHomeDir, googleConnection, resolveGogBinaryPath } from './group.js';
import type { SourceModule } from '../module.js';
import type { GoogleShared, GoogleSourceBehavior, RunAccount } from './shared.js';
import { filesSlot, type GoogleBehaviorContext } from './model.js';

/** The file drain checks this account's current credential before every worker batch. */
function runGmailFileBatches(shared: GoogleBehaviorContext, account: RunAccount): Promise<void> {
  const ctx = shared.ctx;
  const credential = () => {
    const tokens = googleConnection().load(account.key),
      credentials = gmailCredentials();
    return tokens && credentials && hasGoogleScope(tokens, 'gmail') ? { tokens, credentials } : null;
  };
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
    // D10: no file batch starts while compose holds the account; the next scheduled check drains them.
    ready: () => credential() !== null && !gmailReadsHeld(account.id),
    batch: async (signal) => {
      const c = credential();
      if (!c) return;
      await ctx.backfill(
        {
          kind: 'gmail',
          step: 'files',
          maxFileJobs: 1,
          sourceAccount: account,
          fixture: !!gmailFixtureMode(),
          credentials: c.credentials,
          tokens: c.tokens,
          gogBinaryPath: resolveGogBinaryPath(),
          gogHome: gogHomeDir(),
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
    run: (ctx, account, credentials, tokens, signal) =>
      ctx.backfill(
        {
          kind: 'gmail',
          step: 'metadata',
          sourceAccount: account,
          fixture: !!gmailFixtureMode(),
          credentials,
          tokens,
          gogBinaryPath: resolveGogBinaryPath(),
          gogHome: gogHomeDir(),
          workDomains: workDomainsFromEnv(),
          backfillDays: gmailWindowDays(connectorStateDir(), account.key),
        },
        signal,
      ),
    completed: (coordinator, db, account, result) => {
      void runGmailFileBatches(coordinator, account).catch((error) =>
        console.warn('[gmail] file drain failed', describeSyncError(error)),
      );
      if (!result.yielded) finishGmailImport(db, account.id);
    },
    scheduled: (coordinator, db, account, result) => {
      if (result.state !== 'completed' && result.state !== 'yielded') return;
      void runGmailFileBatches(coordinator, account).catch((error) =>
        console.warn('[gmail] file drain failed', describeSyncError(error)),
      );
      // A Disconnect/Reimport during the run must not finish or retire it.
      const current = getSourceConnection(db, account.id);
      if (result.state === 'completed' && current.enabled && current.generation === account.generation)
        finishGmailImport(db, account.id);
    },
    failure: (coordinator, key, err) => {
      const failed = gmailFailure(err);
      if (failed.kind === 'revoked') {
        coordinator.credentialRevoked(key, failed.message);
        return;
      }
      if (failed.log) console.error('[gmail] failure:', describeSyncError(err));
      coordinator.mark('gmail', key, { state: 'interrupted', ...(failed.message ? { message: failed.message } : {}) });
    },
  };
}

/** Gmail owns credential release for every member of one Google account group. */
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
