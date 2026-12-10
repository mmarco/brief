/**
 * What a linked WhatsApp number says about itself and the actions each state
 * allows (add-whatsapp-source). Settings' WhatsApp page renders them
 * (components/settings/BrandPage.tsx). Pure, for tests.
 */
import type { ConnectorState } from '../../../../shared/web/types.js';

type Account = NonNullable<ConnectorState['accounts']>[number];
export type WhatsappAccountAction = 'cancel' | 'relink' | 'check-again' | 'disconnect' | 'delete';

export const WHATSAPP_ACCOUNT_STATE: Partial<Record<Account['state'], string>> = {
  connected: 'Linked',
  importing: 'Importing now…',
  interrupted: 'Import unfinished; Brief tries again',
  'disconnected-retained': 'Disconnected; imported messages kept',
  'cleanup-pending': 'Deleting imported messages…',
};

/** The actions one account allows, in button order. Pure, for tests. */
export function whatsappAccountActions(account: Pick<Account, 'id' | 'state' | 'count'>): WhatsappAccountAction[] {
  switch (account.state) {
    case 'importing':
      return ['cancel', 'disconnect'];
    case 'connected':
    case 'interrupted':
      return ['disconnect'];
    // The browser session (add-browser-session-sources D7): a sign-in repairs a lost session, not a changed web app.
    // Check again reads the page once more: the account returns to connected when the page parses again.
    case 'sign-in-needed':
    case 'sign-in-again':
      return ['relink', 'disconnect'];
    case 'needs-update':
      return ['check-again', 'disconnect'];
    case 'disconnected-retained':
      return account.count > 0 ? ['relink', 'delete'] : ['relink'];
    default:
      return [];
  }
}
