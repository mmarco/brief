import type { SourceModule } from '../module.js';
import { activateGoogleDrive } from '../../../db/google/googleDriveAccounts.js';
import { GoogleDriveError } from '../../../connectors/google-drive/api-client.js';
import type { GoogleShared, GoogleSourceBehavior } from './shared.js';

/** Drive remains an explicit scope; adding a different Google source never activates it. */
export function createGoogleDriveSource(shared: GoogleShared): SourceModule {
  const behavior: GoogleSourceBehavior = {
    activate: (db, key) => activateGoogleDrive(db, key),
    run: (ctx, account, credentials, tokens, signal) =>
      ctx.backfill({ kind: 'google-drive', sourceAccount: account, credentials, tokens }, signal),
    completed: undefined,
    scheduled: undefined,
    failure: (coordinator, key, err) => {
      const safeCode = (err as { code?: unknown } | null)?.code;
      const driveCode =
        err instanceof GoogleDriveError
          ? `google-drive-${err.code}`
          : typeof safeCode === 'string' && safeCode.startsWith('google-drive-')
            ? safeCode
            : null;
      console.error('[google-drive] failure:', driveCode ?? (err instanceof Error ? err.name : 'unknown'));
      coordinator.mark('google-drive', key, {
        state: 'interrupted',
        message: driveCode ? `Google Drive ${driveCode.slice('google-drive-'.length)}` : 'Google Drive import failed',
      });
    },
  };
  shared.register('google-drive', behavior);
  return {
    kind: 'google-drive',
    connect: (options) => shared.connect('google-drive', options),
    cancel: (accountId) => shared.cancel('google-drive', accountId),
    resume: () => shared.resume('google-drive'),
    boot: 'detached',
    runScheduled: (accountId, generation, executionKey) =>
      shared.runScheduledGoogleSource(accountId, generation, 'google-drive', executionKey),
    retention: shared.linkOnly('google-drive'),
    statusExtras: (facts) => ({ accounts: shared.accountRows('google-drive', facts) }),
  };
}
