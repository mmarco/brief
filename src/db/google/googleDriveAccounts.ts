/** Drive is activated only by an explicit grant; metadata and credentials do not activate it. */
import type { Db } from '../index';
export function nextGoogleDriveCorpusIndex(db: Db, accountId: string): number | undefined {
  return (
    db.prepare('SELECT next_corpus_index FROM google_drive_account_state WHERE account_id=?').get(accountId) as
      { next_corpus_index: number } | undefined
  )?.next_corpus_index;
}
export function advanceGoogleDriveCorpus(db: Db, accountId: string, nextIndex: number): void {
  db.prepare(
    `INSERT INTO google_drive_account_state(account_id,next_corpus_index,last_success_at,last_error)
        VALUES(?,?,NULL,NULL) ON CONFLICT(account_id) DO UPDATE SET next_corpus_index=excluded.next_corpus_index,last_error=NULL`,
  ).run(accountId, nextIndex);
}
export function completeGoogleDriveCheck(db: Db, accountId: string, at: number): void {
  db.prepare('UPDATE google_drive_account_state SET last_success_at=?,last_error=NULL WHERE account_id=?').run(
    at,
    accountId,
  );
}
export function recordGoogleDriveError(db: Db, accountId: string, code: string): void {
  db.prepare(
    `INSERT INTO google_drive_account_state(account_id,next_corpus_index,last_success_at,last_error)
          VALUES(?,0,NULL,?) ON CONFLICT(account_id) DO UPDATE SET last_error=excluded.last_error`,
  ).run(accountId, code);
}
import { getSourceConnection, setSourceEnabled, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { googleAccountKey } from '../../source/accountKeys';

export function googleDriveAccounts(db: Db): SourceAccount[] {
  return db
    .prepare("SELECT * FROM source_accounts WHERE source='google-drive' ORDER BY account_key")
    .all() as SourceAccount[];
}
export function activateGoogleDrive(db: Db, address: string): { id: string; key: string; generation: number } {
  const key = googleAccountKey(address);
  const { account, connection } = activateAccount(db, 'google-drive', key, key, 'google-drive-cleanup-pending');
  return { id: account.id, key, generation: connection.generation };
}
export function disableGoogleDrive(db: Db, key?: string): void {
  for (const account of googleDriveAccounts(db))
    if ((key === undefined || account.account_key === key) && getSourceConnection(db, account.id).enabled)
      setSourceEnabled(db, account.id, false);
}
