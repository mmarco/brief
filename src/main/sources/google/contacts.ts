import type { SourceModule } from '../module.js';
import { activateGoogleContacts } from '../../../db/google/googleContactsAccounts.js';
import { beginSourceOperation, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { GOOGLE_CONTACTS_STREAM } from '../../../connectors/google-contacts/source-connector.js';
import { describeSyncError } from '../../sourceSyncErrors.js';
import { browserRunStopped, gmailBrowserState } from './browserGmail.js';
import type { GoogleShared, GoogleSourceBehavior } from './shared.js';

/** Contacts keeps source cards on absence and has no private files. */
export function createGoogleContactsSource(shared: GoogleShared): SourceModule {
  const behavior: GoogleSourceBehavior = {
    activate: (db, key, fullReimport) => {
      const account = activateGoogleContacts(db, key);
      // Explicit Connect/Reimport reads the full saved-contact set again;
      // absence never removes a source card.
      if (fullReimport) beginSourceOperation(db, account.id, GOOGLE_CONTACTS_STREAM);
      return { ...account, generation: getSourceConnection(db, account.id).generation };
    },
    // The account's page (add-browser-session-sources task 6.2).
    run: (ctx, account, browser, signal, fullReimport) =>
      ctx.backfill(
        { kind: 'google-contacts', sourceAccount: account, browser, ...(fullReimport ? { forceFull: true } : {}) },
        signal,
      ),
    completed: undefined,
    scheduled: undefined,
    failure: (coordinator, key, err) => {
      // The run is over: the row keeps no note of its own (make-source-imports-resilient 6.3, D10). A lost session or a
      // changed web app shows as the account's browser state. Any other failure shows from the outcome that the run
      // recorded on the schedule row, with the catalog's text, until a later page commits. Only the safe code is logged.
      if (
        !browserRunStopped('google-contacts', err, () =>
          coordinator.ctx.db ? gmailBrowserState(coordinator.ctx.db, key) : null,
        )
      )
        console.error('[google-contacts] failure:', describeSyncError(err));
      coordinator.mark('google-contacts', key, null);
    },
  };
  shared.register('google-contacts', behavior);
  return {
    kind: 'google-contacts',
    connect: (options) => shared.connect('google-contacts', options),
    cancel: (accountId) => shared.cancel('google-contacts', accountId),
    resume: () => shared.resume('google-contacts'),
    boot: 'detached',
    runScheduled: (accountId, generation, executionKey) =>
      shared.runScheduledGoogleSource(accountId, generation, 'google-contacts', executionKey),
    retention: shared.linkOnly('google-contacts'),
    statusExtras: (facts) => ({ accounts: shared.accountRows('google-contacts', facts) }),
  };
}
