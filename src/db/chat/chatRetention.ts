/** Bounded local Chat cleanup inside the existing account deletion fence. */
import type { Db } from '../index';
import { getSourceAccount, getSourceConnection } from '../source/sourceAccounts';
import { deleteReactionRequestsOfAccount } from '../reactions/reactionRequests';
import { isChatSource } from '../../shared/web/chat';
import { INBOX_ALL_CHOICE, type InboxSourceChoice } from '../../shared/web/inboxConversations';
/**
 * The scope a read job keeps once an account leaves it. A Chat job's scope is rewritten to the accounts it
 * still holds. An Inbox job (consolidate-inbox-filters D9, `{ inbox: choice }`) stays an Inbox choice, never
 * a Chat scope. A choice naming the deleted account widens to its source while the job still holds an account
 * of that source, and to All sources otherwise, so no deleted ID remains.
 */
function prunedScope(
  stored: string,
  accountId: string,
  accounts: ReadonlyArray<{ id: string; source: string }>,
): string {
  const parsed = JSON.parse(stored) as { inbox?: InboxSourceChoice };
  if (parsed.inbox) {
    const choice = parsed.inbox;
    if (choice.kind !== 'source' || choice.accountId !== accountId) return JSON.stringify({ inbox: choice });
    const inbox: InboxSourceChoice = accounts.some((a) => a.source === choice.source)
      ? { kind: 'source', source: choice.source, accountId: null }
      : INBOX_ALL_CHOICE;
    return JSON.stringify({ inbox });
  }
  return JSON.stringify({
    sources: [...new Set(accounts.map((a) => a.source))],
    accountIds: accounts.map((a) => a.id),
  });
}
/**
 * A deleted account's share of every read job, Chat or Inbox: pending records count as skipped, the job
 * keeps its other accounts and committed progress, and a job left with no account goes. No deleted account
 * or record ID remains. Each step runs under the caller's deletion fence.
 */
export async function pruneReadJobsForAccount(db: Db, accountId: string, fenced: () => void): Promise<void> {
  for (;;) {
    const jobId = db
      .prepare('SELECT job_id FROM chat_mark_read_accounts WHERE account_id=? ORDER BY job_id LIMIT 1')
      .pluck()
      .get(accountId) as string | undefined;
    if (!jobId) break;
    for (;;) {
      const removed = db
        .transaction(() => {
          fenced();
          const rows = db
            .prepare('SELECT record_id,done FROM chat_mark_read_records WHERE account_id=? AND job_id=? LIMIT 50')
            .all(accountId, jobId) as Array<{ record_id: string; done: number }>;
          const pending = rows.filter((row) => !row.done).length;
          const remove = db.prepare('DELETE FROM chat_mark_read_records WHERE job_id=? AND record_id=?');
          for (const row of rows) remove.run(jobId, row.record_id);
          db.prepare('UPDATE chat_mark_read_jobs SET processed=processed+?,skipped=skipped+? WHERE id=?').run(
            pending,
            pending,
            jobId,
          );
          return rows.length;
        })
        .immediate();
      if (!removed) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    db.transaction(() => {
      fenced();
      db.prepare('DELETE FROM chat_mark_read_accounts WHERE job_id=? AND account_id=?').run(jobId, accountId);
      const accounts = db
        .prepare(
          'SELECT a.id,a.source FROM chat_mark_read_accounts j JOIN source_accounts a ON a.id=j.account_id WHERE j.job_id=? ORDER BY a.id',
        )
        .all(jobId) as Array<{ id: string; source: string }>;
      if (!accounts.length) db.prepare('DELETE FROM chat_mark_read_jobs WHERE id=?').run(jobId);
      else
        db.prepare(
          `UPDATE chat_mark_read_jobs SET scope_json=?,state=CASE WHEN NOT EXISTS(SELECT 1 FROM chat_mark_read_records WHERE job_id=? AND done=0) AND state<>'cancelled' THEN 'complete' ELSE state END WHERE id=?`,
        ).run(
          prunedScope(
            db.prepare('SELECT scope_json FROM chat_mark_read_jobs WHERE id=?').pluck().get(jobId) as string,
            accountId,
            accounts,
          ),
          jobId,
          jobId,
        );
    }).immediate();
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}
export async function removeChatAccountState(db: Db, accountId: string): Promise<void> {
  if (!isChatSource(getSourceAccount(db, accountId).source)) return;
  const fenced = () => {
    if (getSourceConnection(db, accountId).phase !== 'deleting') throw new Error('chat-account-not-deleting');
  };
  await pruneReadJobsForAccount(db, accountId, fenced);
  // A discarded origin draft may leave the lease as the only durable owned-file path.
  // Stage its inode-bound cleanup claim before the account journal cascades the lease.
  for (const [leaseTable, ownerColumn, prefix] of [
    ['whatsapp_send_file_leases', 'operation_id', 'whatsapp-lease:'],
    ['imessage_send_file_leases', 'part_id', 'imessage-lease:'],
  ] as const) {
    for (;;) {
      const staged = db
        .transaction(() => {
          fenced();
          return db
            .prepare(
              `INSERT OR IGNORE INTO chat_draft_file_cleanup
        (id,account_id,relative_path,expected_device,expected_inode)
        SELECT ?||l.${ownerColumn}||':'||l.file_id,
          l.account_id,l.relative_path,l.expected_device,l.expected_inode
        FROM ${leaseTable} l
        LEFT JOIN chat_draft_file_cleanup c ON c.relative_path=l.relative_path
        WHERE l.account_id=? AND c.id IS NULL LIMIT 50`,
            )
            .run(prefix, accountId).changes;
        })
        .immediate();
      if (!staged) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  for (const [table, extra] of [
    // Accepted WhatsApp work outlives its origin draft. Cascades include successor lineage,
    // authorizations, frozen proofs, upload facts, receipts and file leases. Remove leases
    // before draft-file cleanup consumes its durable path/device/inode reservations.
    ['whatsapp_send_batches', ''],
    ['imessage_send_batches', ''],
    ['slack_send_attempts', ''],
    ['chat_drafts', ''],
    ['chat_follow_overrides', ''],
    ['chat_favorites', "AND kind='conversation'"],
  ] as const) {
    for (;;) {
      const removed = db
        .transaction(() => {
          fenced();
          return db
            .prepare(
              `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE account_id=? ${extra} LIMIT 50)`,
            )
            .run(accountId).changes;
        })
        .immediate();
      if (!removed) break;
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }
  // The account's reaction requests (add-emoji-reactions-and-picker D1) in every state. An account holds few.
  db.transaction(() => {
    fenced();
    deleteReactionRequestsOfAccount(db, accountId);
  }).immediate();
}
