import type { Db } from '../index';
import { getSourceAccount, getSourceConnection } from '../source/sourceAccounts';

export function requireEmailAccountDeletion(db: Db, accountId: string): void {
  const account = getSourceAccount(db, accountId),
    connection = getSourceConnection(db, accountId);
  if (!['gmail', 'apple-mail', 'outlook-mail'].includes(account.source) || connection.phase !== 'deleting')
    throw new Error('email-compose-account-not-deleting');
}

/** Children before parents; one bounded private-state batch per transaction. */
export function deleteEmailAccountWorkBatch(db: Db, accountId: string): number {
  return db.transaction(() => {
    requireEmailAccountDeletion(db, accountId);
    const tables = [
      ['email_compose_attempts', 'account_id=?'],
      ['email_compose_native_journal', 'draft_id IN (SELECT id FROM email_compose_drafts WHERE account_id=?)'],
      ['email_compose_operations', 'draft_id IN (SELECT id FROM email_compose_drafts WHERE account_id=?)'],
      ['email_compose_files', 'account_id=?'],
      ['email_compose_provider_revisions', 'draft_id IN (SELECT id FROM email_compose_drafts WHERE account_id=?)'],
      ['email_compose_local_revisions', 'draft_id IN (SELECT id FROM email_compose_drafts WHERE account_id=?)'],
      ['email_compose_import_issues', 'draft_id IN (SELECT id FROM email_compose_drafts WHERE account_id=?)'],
      ['email_compose_drafts', 'account_id=?'],
    ] as const;
    for (const [table, predicate] of tables) {
      const result = db
        .prepare(`DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${predicate} LIMIT 50)`)
        .run(accountId);
      if (result.changes) return result.changes;
    }
    return 0;
  })();
}
