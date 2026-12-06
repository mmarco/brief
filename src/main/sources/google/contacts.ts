import type { SourceModule } from '../module.js';
import { activateGoogleContacts } from '../../../db/google/googleContactsAccounts.js';
import { beginSourceOperation, getSourceConnection } from '../../../db/source/sourceAccounts.js';
import { GoogleContactsError } from '../../../connectors/google-contacts/errors.js';
import { GOOGLE_CONTACTS_STREAM } from '../../../connectors/google-contacts/source-connector.js';
import { CONTACTS_IMPORT_FAILED } from './status.js';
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
    run: (ctx, account, credentials, tokens, signal, fullReimport) =>
      ctx.backfill(
        {
          kind: 'google-contacts',
          sourceAccount: account,
          credentials,
          tokens,
          ...(fullReimport ? { forceFull: true } : {}),
        },
        signal,
      ),
    completed: undefined,
    scheduled: undefined,
    failure: (coordinator, key, err) => {
      const message = (err as Error | null)?.message ?? String(err);
      console.error(
        '[google-contacts] failure:',
        err instanceof GoogleContactsError ? err.code : err instanceof Error ? err.name : 'unknown',
      );
      coordinator.mark('google-contacts', key, { state: 'interrupted', message: message || CONTACTS_IMPORT_FAILED });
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
