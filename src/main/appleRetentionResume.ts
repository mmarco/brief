/** Resume the accounts left enabled after a selected Apple account is fenced. */
import type { Db } from '../db/index.js';
import { hasEnabledAppleAccount } from '../db/source/sourceAccounts.js';

export function resumeEnabledAppleAccounts(
  db: Db,
  source: 'apple-mail' | 'apple-notes',
  resume: () => Promise<void>,
  onError: (error: unknown) => void,
): boolean {
  const enabled = hasEnabledAppleAccount(db, source);
  if (!enabled) return false;
  void resume().catch(onError);
  return true;
}
