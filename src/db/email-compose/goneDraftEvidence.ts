/**
 * Brief's first-hand evidence of a Gmail draft message that is gone (add-browser-session-sources task 17.1). The browser
 * import reports no deletion until Gmail's sync call is proven (D5a, task 15.2), and absence deletes nothing. But Gmail
 * keeps 1 message for each draft: a save replaces it with a new message, and a delete removes it. So Brief knows that
 * a message it saw for one of its drafts is gone in 2 cases, from its own writes and reads only:
 *
 * - Brief's own read of the same Gmail draft later showed another message (a save through Brief, or an edit that Brief
 *   then read): the earlier message was replaced.
 * - Brief's own writer deleted the draft and Gmail confirmed that it is gone: a settled discard operation of a discarded
 *   private draft (`EmailComposeService.discard` and `recheckOperation`).
 */
import type { Db } from '../index';

/**
 * The live Gmail draft records of `accountId` whose message is gone by Brief's own evidence. Only records that are still
 * Gmail drafts (the DRAFT label): a sent or a deleted record is never named.
 */
export function gmailDraftMessagesGone(db: Db, accountId: string): string[] {
  return db
    .prepare(
      `SELECT DISTINCT r.native_key FROM email_compose_drafts d
       JOIN email_compose_provider_revisions v ON v.draft_id=d.id
       JOIN source_records r ON r.account_id=d.account_id
         AND r.native_key=json_extract(v.snapshot_json,'$.binding.messageId') AND r.state='live'
       JOIN gmail_messages m ON m.record_id=r.id AND m.provider_draft=1
       WHERE d.account_id=? AND d.provider='gmail' AND json_extract(v.snapshot_json,'$.binding.provider')='gmail'
         AND (
           (d.state='discarded' AND EXISTS(SELECT 1 FROM email_compose_operations o
              WHERE o.draft_id=d.id AND o.kind='discard' AND o.state='settled'))
           OR EXISTS(SELECT 1 FROM email_compose_provider_revisions w
              WHERE w.draft_id=d.id
                AND json_extract(w.snapshot_json,'$.binding.draftId')=json_extract(v.snapshot_json,'$.binding.draftId')
                AND json_extract(w.snapshot_json,'$.binding.messageId')<>json_extract(v.snapshot_json,'$.binding.messageId')
                AND (w.created_at>v.created_at OR (w.created_at=v.created_at AND w.rowid>v.rowid)))
         )
       ORDER BY r.native_key`,
    )
    .pluck()
    .all(accountId) as string[];
}
