/** Apple Contacts source deletion; canonical Contacts are never touched. */
import type { Db } from '../index';
import { requireSource } from '../../source/contract';
import { setSourceEnabled } from '../source/sourceAccounts';

export function appleContactsAccounts(
  db: Db,
): { id: string; account_key: string; enabled: number; cleanup_phase: string }[] {
  return db
    .prepare(
      `SELECT a.id,a.account_key,c.enabled,COALESCE(s.cleanup_phase,'idle') cleanup_phase
    FROM source_accounts a JOIN source_connections c ON c.account_id=a.id
    LEFT JOIN apple_contacts_account_state s ON s.account_id=a.id
    WHERE a.source='apple-contacts'`,
    )
    .all() as { id: string; account_key: string; enabled: number; cleanup_phase: string }[];
}

export function keepAppleContactsData(db: Db): void {
  db.transaction(() => {
    requireSource(!appleContactsAccounts(db).some((a) => a.cleanup_phase !== 'idle'), 'contacts-cleanup-pending');
    for (const account of appleContactsAccounts(db)) setSourceEnabled(db, account.id, false);
    db.prepare(
      "UPDATE source_snapshot_runs SET status='abandoned' WHERE status='active' AND account_id IN (SELECT id FROM source_accounts WHERE source='apple-contacts')",
    ).run();
  }).immediate();
}

export function beginAppleContactsDeletion(db: Db): void {
  db.transaction(() => {
    for (const account of appleContactsAccounts(db)) {
      // As Mail and Notes do: the shared disable (a new generation, abandoned
      // runs, and the ingestion owner's buffers dropped), then the phase.
      setSourceEnabled(db, account.id, false);
      db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(account.id);
      db.prepare(
        `INSERT INTO apple_contacts_account_state(account_id,cleanup_phase) VALUES(?,'pending')
        ON CONFLICT(account_id) DO UPDATE SET cleanup_phase='pending',cleanup_error=NULL`,
      ).run(account.id);
    }
  }).immediate();
}

/** Whether a deleted account's cards still have Contact associations the projection has not removed. */
export function appleContactsCardLinksRemain(db: Db, accountId: string): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM contact_source_cards card
    JOIN source_records r ON r.id=card.record_id WHERE r.account_id=? LIMIT 1`,
    )
    .get(accountId);
}
/**
 * A Disconnect's settle stage for Apple Contacts, after the account's deletion
 * finished (the projection takes work only from idle accounts): run the Contact
 * projection until the deleted cards' associations are gone, then clear the
 * cleanup journal. Throws while they remain, and boot adopts the journal again.
 */
export async function settleAppleContactsDeletion(
  db: Db,
  accountId: string,
  project: () => Promise<{ status: string }>,
): Promise<void> {
  for (let pass = 0; pass < 1000 && appleContactsCardLinksRemain(db, accountId); pass++)
    if ((await project()).status === 'unavailable') break;
  if (appleContactsCardLinksRemain(db, accountId)) throw new Error('Contacts cleanup projection pending');
  db.prepare(
    "UPDATE apple_contacts_account_state SET cleanup_phase='idle',cleanup_error=NULL,last_authoritative_at=NULL,cutover_phase='importing' WHERE account_id=?",
  ).run(accountId);
}
