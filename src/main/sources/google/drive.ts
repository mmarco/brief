import type { SourceModule } from '../module.js';
import { activateGoogleDrive } from '../../../db/google/googleDriveAccounts.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import type { GoogleShared, GoogleSourceBehavior } from './shared.js';
import { browserRunStopped, gmailBrowserState } from './browserGmail.js';

/**
 * A Google sign-in of a new account enables Drive with the other three apps (add-browser-session-sources D13).
 * Disconnect Drive on its row stops Drive alone, and a Drive off by the user's choice stays off after Reconnect, Sign
 * in again and Repair sign-ins until the user selects Connect on its row (`GoogleSignIn.connectThroughBrowser`).
 */
export function createGoogleDriveSource(shared: GoogleShared): SourceModule {
  const behavior: GoogleSourceBehavior = {
    activate: (db, key) => activateGoogleDrive(db, key),
    // The account's page (add-browser-session-sources task 6.3).
    run: (ctx, account, browser, signal) =>
      ctx.backfill({ kind: 'google-drive', sourceAccount: account, browser }, signal),
    completed: undefined,
    scheduled: undefined,
    failure: (coordinator, key, err) => {
      // The run is over: the row keeps no note of its own (make-source-imports-resilient 7.5, D10). A lost session or a
      // changed web app shows as the account's browser state. Any other failure shows from the outcome that the run
      // recorded on the schedule row, with the catalog's text, until a later page commits. A refused shared drive is
      // set aside and is no failure of the run. Only the safe code is logged.
      if (
        !browserRunStopped('google-drive', err, () =>
          coordinator.ctx.db ? gmailBrowserState(coordinator.ctx.db, key) : null,
        )
      )
        console.error('[google-drive] failure:', describeSyncError(err));
      coordinator.mark('google-drive', key, null);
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
