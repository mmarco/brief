/** Outlook Mail source accounts (one per Microsoft account) and their import state. */
import type { Db } from '../index';
import { getSourceConnection, setSourceEnabled, type SourceAccount } from '../source/sourceAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import { stmt } from '../statements';
import { OUTLOOK_HELD_SQL } from './outlookMail';
import { currentRecordSql } from '../source/sourceRecords';

export interface OutlookMailSourceAccount {
  id: string;
  key: string;
  generation: number;
}

export function outlookMailAccounts(db: Db): SourceAccount[] {
  return stmt(
    db,
    "SELECT * FROM source_accounts WHERE source='outlook-mail' ORDER BY account_key",
  ).all() as SourceAccount[];
}

export function enabledOutlookMailAccounts(db: Db): SourceAccount[] {
  return outlookMailAccounts(db).filter((a) => getSourceConnection(db, a.id).enabled);
}

/** Cancel of one account's import: it stops being checked; its records, state and credential stay. */
export function disableOutlookMailAccount(db: Db, accountId: string): void {
  for (const a of enabledOutlookMailAccounts(db)) if (a.id === accountId) setSourceEnabled(db, a.id, false);
}

/** Enable one Microsoft account's Outlook Mail beside any others, starting (or restarting) its import at `lower`. */
export function activateOutlookMail(db: Db, key: string, label: string, lower: number): OutlookMailSourceAccount {
  const { account, connection } = activateAccount(db, 'outlook-mail', key, label, 'outlook-mail-retention-pending');
  stmt(
    db,
    `INSERT INTO outlook_mail_account_state(account_id,phase,lower_bound) VALUES(?,'importing',?)
    ON CONFLICT(account_id) DO UPDATE SET phase='importing',lower_bound=excluded.lower_bound`,
  ).run(account.id, lower);
  return { id: account.id, key: account.account_key, generation: connection.generation };
}

/** A completed import or scheduled check: the account's walk is complete. */
export function finishOutlookMailImport(db: Db, accountId: string, now: number): void {
  stmt(db, "UPDATE outlook_mail_account_state SET phase='complete',last_success_at=? WHERE account_id=?").run(
    now,
    accountId,
  );
}

/** Whether the account has completed an import or check (`last_success_at` set). */
export function outlookMailImported(db: Db, accountId: string): boolean {
  const row = stmt(db, 'SELECT last_success_at FROM outlook_mail_account_state WHERE account_id=?').get(accountId) as
    { last_success_at: number | null } | undefined;
  return row?.last_success_at != null;
}

/**
 * Current held messages only: a message in Junk, Deleted Items, Outbox or Sync Issues is not counted, nor one
 * Microsoft proved deleted (retained, currentRecordSql).
 */
export function outlookMailMessageCount(db: Db, accountId: string): number {
  return (
    stmt(
      db,
      `SELECT count(*) n FROM outlook_mail_messages m WHERE account_id=? AND ${OUTLOOK_HELD_SQL} AND ${currentRecordSql('m', '?', 'active')}`,
    ).get(accountId, accountId) as { n: number }
  ).n;
}
