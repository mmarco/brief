/**
 * What a Google account says about itself, and the actions each state allows
 * (specs/google-accounts, "Per-account rows and actions in Settings"). Moved
 * unchanged from the per-source rows when Settings became brand → account →
 * app (tighten-manuscript-design). Pure, for tests.
 */
import type { ConnectorState } from '../../../shared/web/types.js';
import { BROWSER_ACCOUNT_STATE_LABELS } from '../../../shared/web/browserSession.js';

export type GoogleRowSource = 'gmail' | 'google-calendar' | 'google-contacts' | 'google-drive';
export type GoogleAccount = NonNullable<ConnectorState['accounts']>[number];
export type GoogleAccountAction = 'cancel' | 'reimport' | 'disconnect' | 'connect' | 'delete';

/** What each Google account says about itself on a source's row. */
export const GOOGLE_ACCOUNT_STATE: Record<GoogleAccount['state'], string> = {
  connected: 'Connected',
  importing: 'Importing now…',
  interrupted: 'Import unfinished; Brief tries again',
  available: 'Not imported',
  'disconnected-retained': 'Disconnected; imported data kept',
  'cleanup-pending': 'Deleting imported data…',
  'permission-denied': 'Access needed',
  'reconnect-needed': 'Reconnect needed',
  paused: 'Sync paused',
  unavailable: 'Not available',
  replaced: 'Reimport needed',
  ...BROWSER_ACCOUNT_STATE_LABELS,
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
 * Retry, so it has none here. A browser state that needs sign-in has no row
 * action: the account's Reconnect covers it.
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

/**
 * The actions of one app's entry in an account block. Disconnect of a whole account is on the account block, so an
 * entry offers no Disconnect. The account menu owns the shared browser sign-in.
 */
export function googleEntryActions(
  account: Pick<GoogleAccount, 'id' | 'state' | 'count'>,
): Exclude<GoogleAccountAction, 'disconnect'>[] {
  return googleAccountActions(account).filter((action) => action !== 'disconnect');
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
