/** Explicit activation only; a stored credential or legacy card never enables Contacts. */
import type { Db } from '../index';
export function recordGoogleContactsError(db: Db, accountId: string, code: string): void {
  db.prepare(
    `INSERT INTO google_contacts_account_state(account_id,last_error) VALUES(?,?)
          ON CONFLICT(account_id) DO UPDATE SET last_error=excluded.last_error`,
  ).run(accountId, code);
}
export function recordGoogleContactsCoverage(
  db: Db,
  accountId: string,
  checkpoint: { syncToken: string | null; query: string; mode: string; removalCoverage: string },
  completeAt: number | null,
  syncTokenAt: number | null,
): void {
  db.prepare(
    `INSERT INTO google_contacts_account_state
    (account_id,last_success_at,sync_token,sync_token_at,query_fingerprint,walk_mode,removal_coverage,last_error)
    VALUES(?,?,?,?,?,?,?,NULL)
    ON CONFLICT(account_id) DO UPDATE SET last_success_at=COALESCE(excluded.last_success_at,google_contacts_account_state.last_success_at),
      sync_token=excluded.sync_token,
      sync_token_at=COALESCE(excluded.sync_token_at,google_contacts_account_state.sync_token_at),
      query_fingerprint=excluded.query_fingerprint,walk_mode=excluded.walk_mode,
      removal_coverage=excluded.removal_coverage,last_error=NULL`,
  ).run(
    accountId,
    completeAt,
    checkpoint.syncToken,
    syncTokenAt,
    checkpoint.query,
    checkpoint.mode,
    checkpoint.removalCoverage,
  );
}
import { getSourceConnection, setSourceEnabled, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { googleAccountKey } from '../../source/accountKeys';

export interface GoogleContactsSourceAccount {
  id: string;
  key: string;
  generation: number;
}
export function googleContactsAccounts(db: Db): SourceAccount[] {
  return db
    .prepare("SELECT * FROM source_accounts WHERE source='google-contacts' ORDER BY account_key")
    .all() as SourceAccount[];
}
export function enabledGoogleContactsAccounts(db: Db): SourceAccount[] {
  return googleContactsAccounts(db).filter((a) => !!getSourceConnection(db, a.id).enabled);
}
export function activateGoogleContacts(db: Db, address: string): GoogleContactsSourceAccount {
  const key = googleAccountKey(address);
  const { account, connection } = activateAccount(db, 'google-contacts', key, key, 'google-contacts-cleanup-pending');
  return { id: account.id, key, generation: connection.generation };
}
/** Cancel or a revoked credential: stop one Google account's Contacts (or every one, without a key), keep every card. */
export function disableGoogleContacts(db: Db, key?: string): void {
  for (const account of enabledGoogleContactsAccounts(db))
    if (key === undefined || account.account_key === key) setSourceEnabled(db, account.id, false);
}
