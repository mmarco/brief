/**
 * Inbox filters' account-owned rows (consolidate-inbox-filters D6, D10): Brief mail stars, exact-message stars
 * (complete-uat-ws03-chat-threads-stars D9), WhatsApp starred facts, conversation star opt-outs (unify-inbox-stars D3)
 * and this account's share of Inbox Mark all read jobs. Runs for every source in the account's
 * delete-source-data stage under the deletion fence, before its records go; a Keep never reaches it.
 */
import type { Db } from '../index';
import { getSourceConnection } from '../source/sourceAccounts';
import { pruneReadJobsForAccount } from '../chat/chatRetention';
import { removeAccountStars } from '../stars/messageStarLifecycle';

/** Each table and its primary key: they are WITHOUT ROWID, so batches delete by key. */
const TABLES = [
  ['inbox_mail_stars', 'account_id,identity_kind,identity_id'],
  ['whatsapp_starred_messages', 'account_id,chat_jid,msg_id'],
  ['whatsapp_starred_state', 'account_id'],
  // unify-inbox-stars D3: the Slack conversation star opt-outs. The source_accounts cascade stays a second guard, but no
  // production path deletes that row.
  ['conversation_star_opt_outs', 'account_id,source,conversation_id'],
] as const;

export async function removeInboxAccountState(db: Db, accountId: string): Promise<void> {
  const fenced = (): void => {
    if (getSourceConnection(db, accountId).phase !== 'deleting') throw new Error('inbox-account-not-deleting');
  };
  fenced();
  await pruneReadJobsForAccount(db, accountId, fenced);
  // The user's own message stars: a handful of rows, removed in one fenced transaction.
  db.transaction(() => {
    fenced();
    removeAccountStars(db, accountId);
  }).immediate();
  for (const [table, key] of TABLES) {
    for (;;) {
      const removed = db
        .transaction(() => {
          fenced();
          return db
            .prepare(`DELETE FROM ${table} WHERE (${key}) IN (SELECT ${key} FROM ${table} WHERE account_id=? LIMIT 50)`)
            .run(accountId).changes;
        })
        .immediate();
      if (!removed) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
}
