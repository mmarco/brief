/**
 * What a linked WhatsApp number says about itself and the actions each state
 * allows (add-whatsapp-source). Settings' WhatsApp page renders them
 * (components/settings/BrandPage.tsx). Pure, for tests.
 */
import type { ConnectorState } from '../../../../shared/web/types.js';

type Account = NonNullable<ConnectorState['accounts']>[number];
export type WhatsappAccountAction = 'cancel' | 'relink' | 'disconnect' | 'delete';

export const WHATSAPP_ACCOUNT_STATE: Partial<Record<Account['state'], string>> = {
  connected: 'Linked',
  importing: 'Importing now…',
  interrupted: 'Import unfinished; Brief tries again',
  'link-lost': 'Link again needed',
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
    case 'link-lost':
      return ['relink', 'disconnect'];
    case 'disconnected-retained':
      return account.count > 0 ? ['relink', 'delete'] : ['relink'];
    default:
      return [];
  }
}
