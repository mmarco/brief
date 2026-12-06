/**
 * What a Google account says about itself, and the actions each state allows
 * (specs/google-accounts, "Per-account rows and actions in Settings"). Moved
 * unchanged from the per-source rows when Settings became brand → account →
 * app (tighten-manuscript-design). Pure, for tests.
 */
import type { ConnectorState } from '../../../shared/web/types.js';

export type GoogleRowSource = 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';
export type GoogleAccount = NonNullable<ConnectorState['accounts']>[number];
export type GoogleAccountAction = 'cancel' | 'reimport' | 'disconnect' | 'connect' | 'delete';
/** A Google account's states: every account state but Microsoft's admin approval. */
export type GoogleAccountState = Exclude<GoogleAccount['state'], 'admin-approval-needed'>;

/** What each Google account says about itself on a source's row. */
export const GOOGLE_ACCOUNT_STATE: Record<GoogleAccountState, string> = {
  connected: 'Connected',
  importing: 'Importing now…',
  interrupted: 'Import unfinished; Brief tries again',
  available: 'Access granted, not imported',
  'disconnected-retained': 'Disconnected; imported data kept',
  'cleanup-pending': 'Deleting imported data…',
  'permission-denied': 'Access needed',
  'account-missing': 'Not available',
  'scope-missing': 'Access not granted',
  'reconnect-needed': 'Reconnect needed',
  paused: 'Sync paused',
  'link-lost': 'Link again needed',
  unavailable: 'Not available',
  replaced: 'Reimport needed',
};

export const GOOGLE_COUNT_NOUN: Record<GoogleRowSource, string> = {
  gmail: 'messages',
  'google-calendar': 'events',
  'google-contacts': 'cards',
  'google-drive': 'files',
};

/**
 * The actions one Google account allows on one app's row, in button order
 * (specs/google-accounts, "Per-account rows and actions in Settings"). Pure,
 * for tests. A cleanup pending retries through the row's pending-operation
 * Retry, so it has none here. Access not granted and Reconnect needed have no
 * row action: the account's one Grant access to all covers them
 * (`googleGrantSource`).
 */
export function googleAccountActions(account: Pick<GoogleAccount, 'id' | 'state' | 'count'>): GoogleAccountAction[] {
  switch (account.state) {
    case 'importing':
      return ['cancel', 'reimport', 'disconnect'];
    case 'connected':
    case 'interrupted':
      return ['reimport', 'disconnect'];
    case 'paused':
    case 'available':
      return ['connect'];
    case 'disconnected-retained':
      return account.id && account.count > 0 ? ['reimport', 'delete'] : ['reimport'];
    default:
      return [];
  }
}

export function googleActionLabel(action: GoogleAccountAction): string {
  switch (action) {
    case 'cancel':
      return 'Cancel';
    case 'reimport':
      return 'Reimport';
    case 'disconnect':
      return 'Disconnect';
    case 'connect':
      return 'Connect';
    case 'delete':
      return 'Delete imported data';
  }
}

/**
 * Grant access to all (one Google consent for every service of the account):
 * the app to send it through, the first one Google still has to grant or that
 * needs a reconnect, or null when the account needs no consent.
 */
export function googleGrantSource(
  apps: ReadonlyArray<{
    source: GoogleRowSource;
    state: GoogleAccount['state'];
    googleConsentReview?: boolean | undefined;
    gmailStarSync?: GoogleAccount['gmailStarSync'];
  }>,
): GoogleRowSource | null {
  return (
    apps.find(
      (app) =>
        app.state !== 'cleanup-pending' &&
        app.state !== 'disconnected-retained' &&
        (app.state === 'scope-missing' ||
          app.state === 'reconnect-needed' ||
          app.googleConsentReview ||
          app.gmailStarSync === 'not-enabled'),
    )?.source ?? null
  );
}
