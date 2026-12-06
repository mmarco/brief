/**
 * Google Calendar account identity and activation. An account is the Google
 * account the shared Google sign-in verified (src/connectors/googleAccount.ts),
 * the same key Gmail uses. Nothing here enables an account on its own:
 * activateGoogleCalendar runs only after a sign-in that granted Calendar or an
 * explicit Connect. A credential, a Gmail account, retained records or a
 * checkpoint never enable it.
 */
import type { Db } from '../index';
import { getSourceConnection, setSourceEnabled, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { googleAccountKey } from '../../source/accountKeys';

export interface GoogleCalendarSourceAccount {
  id: string;
  key: string;
  generation: number;
}

export function googleCalendarAccounts(db: Db): SourceAccount[] {
  return db
    .prepare("SELECT * FROM source_accounts WHERE source='google-calendar' ORDER BY account_key")
    .all() as SourceAccount[];
}
export function enabledGoogleCalendarAccounts(db: Db): SourceAccount[] {
  return googleCalendarAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}
/**
 * Enable the verified Google account's Calendar import. Each Google account
 * runs beside the others: activating one never disables another. Refused
 * while that account's Disconnect or deletion is still pending.
 */
export function activateGoogleCalendar(db: Db, address: string): GoogleCalendarSourceAccount {
  const key = googleAccountKey(address);
  const { account, connection } = activateAccount(db, 'google-calendar', key, key, 'google-calendar-cleanup-pending');
  return { id: account.id, key: account.account_key, generation: connection.generation };
}
/** Cancel or a revoked credential: stop one Google account's import (or every one, without a key), keep every record. */
export function disableGoogleCalendar(db: Db, key?: string): void {
  for (const account of enabledGoogleCalendarAccounts(db))
    if (key === undefined || account.account_key === key) setSourceEnabled(db, account.id, false);
}
