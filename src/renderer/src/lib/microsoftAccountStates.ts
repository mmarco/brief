/**
 * What a Microsoft account says about itself on its Outlook Mail row, and the
 * actions each state allows (add-microsoft-outlook-mail,
 * specs/settings-brand-accounts "The Microsoft page"). Pure, for tests.
 */
import type { ConnectorState } from '../../../shared/web/types.js';
import { GOOGLE_ACCOUNT_STATE } from './googleAccountStates.js';

type MicrosoftAccount = NonNullable<ConnectorState['accounts']>[number];

export type MicrosoftAccountAction =
  'cancel' | 'reimport' | 'copy-approval' | 'try-again' | 'reconnect' | 'connect' | 'delete';

export const MICROSOFT_ACCOUNT_STATE: Record<MicrosoftAccount['state'], string> = {
  ...GOOGLE_ACCOUNT_STATE,
  connected: 'Connected',
  importing: 'Importing…',
  'admin-approval-needed': 'Needs admin approval',
  'reconnect-needed': 'Reconnect needed',
  'scope-missing': 'Permission missing',
  paused: 'Paused',
  'disconnected-retained': 'Disconnected; imported data kept',
  'cleanup-pending': 'Deleting imported data…',
};

/**
 * The actions one Microsoft account's Outlook Mail row allows, in button
 * order, as Gmail's do: Cancel pauses a running import (the credential is
 * kept), and Delete needs imported data. Disconnect is the account's own
 * action, not a row's; a pending deletion retries through its
 * pending-operation Retry, so it has none here.
 */
export function microsoftAccountActions(
  account: Pick<MicrosoftAccount, 'id' | 'state' | 'count'>,
): MicrosoftAccountAction[] {
  switch (account.state) {
    case 'importing':
      return ['cancel', 'reimport'];
    case 'connected':
    case 'interrupted':
      return ['reimport'];
    case 'admin-approval-needed':
      return ['copy-approval', 'try-again'];
    case 'reconnect-needed':
      return ['reconnect'];
    case 'scope-missing':
    case 'paused':
      return ['connect'];
    case 'disconnected-retained':
      return account.id && account.count > 0 ? ['connect', 'delete'] : ['connect'];
    default:
      return [];
  }
}

export function microsoftActionLabel(action: MicrosoftAccountAction): string {
  switch (action) {
    case 'cancel':
      return 'Cancel';
    case 'reimport':
      return 'Reimport';
    case 'copy-approval':
      return 'Copy approval link';
    case 'try-again':
      return 'Try again';
    case 'reconnect':
      return 'Reconnect';
    case 'connect':
      return 'Connect';
    case 'delete':
      return 'Delete imported mail';
  }
}
