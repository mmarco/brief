import type { SourceModule } from '../module.js';
import { activateGoogleCalendar } from '../../../db/google/googleCalendarAccounts.js';
import { workDomainsFromEnv } from '../../env.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { browserRunStopped, gmailBrowserState } from './browserGmail.js';
import type { GoogleShared, GoogleSourceBehavior } from './shared.js';

export function createGoogleCalendarSource(shared: GoogleShared): SourceModule {
  const behavior: GoogleSourceBehavior = {
    activate: (db, key) => activateGoogleCalendar(db, key),
    // The account's page (add-browser-session-sources task 6.1).
    run: (ctx, account, browser, signal) =>
      ctx.backfill(
        { kind: 'google-calendar', sourceAccount: account, browser, workDomains: workDomainsFromEnv() },
        signal,
      ),
    completed: undefined,
    scheduled: undefined,
    failure: (coordinator, key, err) => {
      // The run is over: the row keeps no note of its own (make-source-imports-resilient 5.4, D10). A lost session or a
      // changed web app shows as the account's browser state. Any other failure shows from the outcome that the run
      // recorded on the schedule row, with the catalog's text, until a later page commits. Only the safe code is logged.
      if (
        !browserRunStopped('google-calendar', err, () =>
          coordinator.ctx.db ? gmailBrowserState(coordinator.ctx.db, key) : null,
        )
      )
        console.error('[google-calendar] failure:', describeSyncError(err));
      coordinator.mark('google-calendar', key, null);
    },
  };
  shared.register('google-calendar', behavior);
  return {
    kind: 'google-calendar',
    connect: (options) => shared.connect('google-calendar', options),
    cancel: (accountId) => shared.cancel('google-calendar', accountId),
    resume: () => shared.resume('google-calendar'),
    boot: 'detached',
    runScheduled: (accountId, generation, executionKey) =>
      shared.runScheduledGoogleSource(accountId, generation, 'google-calendar', executionKey),
    retention: shared.linkOnly('google-calendar'),
    statusExtras: (facts) => ({ accounts: shared.accountRows('google-calendar', facts) }),
  };
}
