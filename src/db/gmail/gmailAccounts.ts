import type { Db } from '../index';
import { getSourceConnection, setSourceEnabled, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { stmt } from '../statements';
import { removeSourceRecords } from '../source/sourceRetention';
import { gmailMailboxKey } from '../../source/accountKeys';
export interface GmailSourceAccount {
  id: string;
  key: string;
  generation: number;
}
export function gmailAccounts(db: Db): SourceAccount[] {
  return db.prepare("SELECT * FROM source_accounts WHERE source='gmail' ORDER BY account_key").all() as SourceAccount[];
}
export function enabledGmailAccounts(db: Db): SourceAccount[] {
  return gmailAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}
/** Cancel or a revoked credential: stop one Google account's Gmail (or every one, without a key), keeping every record. */
export function disableGmail(db: Db, key?: string): void {
  for (const a of enabledGmailAccounts(db))
    if (key === undefined || a.account_key === key) setSourceEnabled(db, a.id, false);
}
export function activateGmail(db: Db, email: string, lower: number): GmailSourceAccount {
  const key = gmailMailboxKey(email);
  // Each Google account's mailbox runs beside the others: activating one never
  // disables another (add-multiple-google-accounts).
  const { account, connection } = activateAccount(db, 'gmail', key, email, () => {
    throw new Error('Gmail cleanup pending');
  });
  stmt(
    db,
    `INSERT INTO gmail_cutover_state(account_id,phase,lower_bound) VALUES(?,'importing',?)
  ON CONFLICT(account_id) DO UPDATE SET phase='importing',lower_bound=excluded.lower_bound`,
  ).run(account.id, lower);
  return { id: account.id, key: account.account_key, generation: connection.generation };
}
/** A completed import or scheduled check: the account's walk is complete. */
export function finishGmailImport(db: Db, id: string): void {
  db.prepare(
    "UPDATE gmail_cutover_state SET phase=CASE WHEN phase='importing' THEN 'complete' ELSE phase END,last_success_at=? WHERE account_id=?",
  ).run(Date.now(), id);
}
/**
 * Whole-account deletion in one call, leaving the account disabled and
 * 'deleting' until its files are cleaned. The app runs the same stages through
 * src/main/sourceRetention.ts (records off main, page by page); tests and
 * small fixtures use this.
 */
export function removeGmailSourceData(db: Db, id: string): void {
  db.transaction(() => {
    setSourceEnabled(db, id, false);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(id);
  }).immediate();
  removeSourceRecords(db, 'gmail', id);
  db.transaction(() => {
    db.prepare('DELETE FROM source_checkpoints WHERE account_id=?').run(id);
    db.prepare('DELETE FROM gmail_cutover_state WHERE account_id=?').run(id);
  }).immediate();
}
