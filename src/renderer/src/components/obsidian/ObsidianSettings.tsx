/**
 * What an Obsidian vault says about itself, the contexts a vault can hold
 * (D100) and the actions each state allows (add-obsidian-source). Settings'
 * Obsidian page renders them (components/settings/BrandPage.tsx). Pure.
 */
import type { ConnectorState } from '../../../../shared/web/types.js';

type Account = NonNullable<ConnectorState['accounts']>[number];
export type VaultContext = 'personal' | 'work' | 'ambiguous';
export type ObsidianVaultAction = 'cancel' | 'reimport' | 'disconnect' | 'delete';

export const CONTEXT_CHOICES: ReadonlyArray<{ value: VaultContext; label: string }> = [
  { value: 'work', label: 'Work' },
  { value: 'personal', label: 'Personal' },
  { value: 'ambiguous', label: 'Mixed' },
];

export const OBSIDIAN_VAULT_STATE: Partial<Record<Account['state'], string>> = {
  connected: 'Connected',
  importing: 'Importing now…',
  'permission-denied': 'macOS access needed',
  unavailable: 'Vault not available',
  replaced: 'Vault replaced; Reimport needed',
  'disconnected-retained': 'Disconnected; imported notes kept',
  'cleanup-pending': 'Deleting imported notes…',
};

/** The actions one vault allows, in button order. Pure, for tests. */
export function obsidianVaultActions(account: Pick<Account, 'state' | 'count'>): ObsidianVaultAction[] {
  switch (account.state) {
    case 'importing':
      return ['cancel', 'disconnect'];
    case 'connected':
      return ['reimport', 'disconnect'];
    case 'permission-denied':
    case 'unavailable':
      return ['disconnect'];
    case 'replaced':
      return ['reimport', 'disconnect'];
    case 'disconnected-retained':
      return account.count > 0 ? ['reimport', 'delete'] : ['reimport'];
    default:
      return [];
  }
}
