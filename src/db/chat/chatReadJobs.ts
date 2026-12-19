/** Durable, cancellable local marking. Snapshot acceptance happens in the worker transaction, before Started. */
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import type { ChatReadJob, ChatScope, SourceConversationRef } from '../../shared/web/chat';
import { isChatSource } from '../../shared/web/chat';
import { chatScopeAccounts, requireChatAccount, requireConversation } from './chatLocalState';
import { chatUnreadCandidates } from './chatCatchUp';
import { setRecordRead } from '../inbox/recordReadState';
import { CHAT_ADAPTERS } from './chatConversations';
import type { InboxSourceChoice } from '../../shared/web/inboxConversations';
export function getChatReadJob(db: Db, id: string): ChatReadJob | null {
  return (
    (db
      .prepare('SELECT id,state,total,processed,skipped,error_code error FROM chat_mark_read_jobs WHERE id=?')
      .get(id) as ChatReadJob | undefined) ?? null
  );
}
export function listChatReadJobs(db: Db): ChatReadJob[] {
  return db
    .prepare(
      'SELECT id,state,total,processed,skipped,error_code error FROM chat_mark_read_jobs ORDER BY started_at DESC,id DESC LIMIT 20',
    )
    .all() as ChatReadJob[];
}
export function chatReadJobAccounts(db: Db, id: string): string[] {
  if (!getChatReadJob(db, id)) throw new Error('chat-read-job-missing');
  return db
    .prepare('SELECT account_id FROM chat_mark_read_accounts WHERE job_id=? ORDER BY account_id')
    .pluck()
    .all(id) as string[];
}
export function pauseChatReadJob(db: Db, id: string): void {
  db.prepare("UPDATE chat_mark_read_jobs SET state='paused' WHERE id=? AND state IN ('preparing','running')").run(id);
}
/**
 * Deletes jobs older than 7 days that can no longer progress, with their records and accounts: finished ones and,
 * since nothing resumes a job, paused (a worker crash) and failed ones too. A running or preparing job stays.
 */
export function sweepChatReadJobs(db: Db, now: number): void {
  db.prepare(
    "DELETE FROM chat_mark_read_jobs WHERE state IN ('complete','cancelled','paused','failed') AND started_at<?",
  ).run(now - 7 * 86400000);
}
/** Worker-only write. One snapshot, one injected clock, including the precise local-choice revision. */
export function snapshotChatReadJob(
  db: Db,
  scope: ChatScope,
  now: number,
  conversation?: SourceConversationRef,
): ChatReadJob {
  const id = randomUUID();
  db.transaction(() => {
    const accounts = chatScopeAccounts(db, scope);
    if (conversation) {
      requireConversation(db, conversation);
      if (!scope.sources.includes(conversation.source) || !scope.accountIds.includes(conversation.accountId))
        throw new Error('invalid-chat-scope');
    }
    const { sql, params } = chatUnreadCandidates(db, scope, now);
    const acceptedScope: ChatScope = {
      sources: [...new Set(accounts.map((a) => a.source))],
      accountIds: accounts.map((a) => a.id),
    };
    db.prepare("INSERT INTO chat_mark_read_jobs(id,scope_json,started_at,state) VALUES(?,?,?,'preparing')").run(
      id,
      JSON.stringify(acceptedScope),
      now,
    );
    const holdAccount = db.prepare('INSERT INTO chat_mark_read_accounts(job_id,account_id) VALUES(?,?)');
    for (const account of accounts) holdAccount.run(id, account.id);
    db.prepare(
      `INSERT INTO chat_mark_read_records(job_id,record_id,account_id,revision,choice_revision)
      SELECT @jobId,c.id,c.accountId,c.revision,coalesce(rs.choice_revision,0) FROM (${sql}) c LEFT JOIN record_read_state rs ON rs.record_id=c.id ${conversation ? 'WHERE c.source=@conversationSource AND c.accountId=@conversationAccount AND c.nativeConversationId=@conversationNative' : ''}`,
    ).run({
      ...params,
      jobId: id,
      ...(conversation
        ? {
            conversationSource: conversation.source,
            conversationAccount: conversation.accountId,
            conversationNative: conversation.nativeConversationId,
          }
        : {}),
    });
    db.prepare(
      "UPDATE chat_mark_read_jobs SET total=(SELECT count(*) FROM chat_mark_read_records WHERE job_id=?),state=CASE WHEN EXISTS(SELECT 1 FROM chat_mark_read_records WHERE job_id=?) THEN 'running' ELSE 'complete' END WHERE id=?",
    ).run(id, id, id);
  }).immediate();
  return getChatReadJob(db, id)!;
}
/**
 * Worker-only write (consolidate-inbox-filters D9): Inbox's Mark all read. Main fixed the record set at
 * invocation from the Unread rule under the source choice (`inboxUnreadSnapshot`); this takes each record that
 * is still live, belongs to one of the accounts main named and whose account is not being removed, with its
 * revision and local-choice revision, in one transaction, so stepChatReadJob skips any that changed since.
 * Records that arrive later are never in the set. Never a provider write.
 */
export function snapshotInboxReadJob(
  db: Db,
  request: { choice: InboxSourceChoice; accountIds: string[]; recordIds: string[] },
  now: number,
): ChatReadJob {
  const id = randomUUID();
  db.transaction(() => {
    db.prepare("INSERT INTO chat_mark_read_jobs(id,scope_json,started_at,state) VALUES(?,?,?,'preparing')").run(
      id,
      JSON.stringify({ inbox: request.choice }),
      now,
    );
    const take = db.prepare(
      `INSERT OR IGNORE INTO chat_mark_read_records(job_id,record_id,account_id,revision,choice_revision)
       SELECT @job,r.id,r.account_id,r.revision,coalesce(rs.choice_revision,0) FROM source_records r
       JOIN source_connections c ON c.account_id=r.account_id LEFT JOIN record_read_state rs ON rs.record_id=r.id
       WHERE r.id=@record AND r.state='live' AND c.phase NOT IN ('deleting','disconnecting')
         AND r.account_id IN (SELECT value FROM json_each(@accounts))`,
    );
    const accounts = JSON.stringify([...new Set(request.accountIds)]);
    for (const record of new Set(request.recordIds)) take.run({ job: id, record, accounts });
    db.prepare(
      'INSERT INTO chat_mark_read_accounts(job_id,account_id) SELECT DISTINCT job_id,account_id FROM chat_mark_read_records WHERE job_id=?',
    ).run(id);
    db.prepare(
      "UPDATE chat_mark_read_jobs SET total=(SELECT count(*) FROM chat_mark_read_records WHERE job_id=?),state=CASE WHEN EXISTS(SELECT 1 FROM chat_mark_read_records WHERE job_id=?) THEN 'running' ELSE 'complete' END WHERE id=?",
    ).run(id, id, id);
  }).immediate();
  return getChatReadJob(db, id)!;
}
export function stepChatReadJob(db: Db, id: string, now: number): ChatReadJob {
  db.transaction(() => {
    const job = getChatReadJob(db, id);
    if (!job) throw new Error('chat-read-job-missing');
    if (job.state !== 'running') return;
    const rows = db
      .prepare(
        `SELECT s.record_id,s.revision,s.choice_revision,r.revision current_revision,r.state,c.phase,coalesce(rs.choice_revision,0) current_choice
      FROM chat_mark_read_records s LEFT JOIN source_records r ON r.id=s.record_id LEFT JOIN source_connections c ON c.account_id=s.account_id
      LEFT JOIN record_read_state rs ON rs.record_id=s.record_id WHERE s.job_id=? AND s.done=0 ORDER BY s.record_id LIMIT 50`,
      )
      .all(id) as Array<{
      record_id: string;
      revision: number;
      choice_revision: number;
      current_revision: number | null;
      state: string | null;
      phase: string | null;
      current_choice: number;
    }>;
    let skipped = 0;
    for (const row of rows) {
      const valid =
        row.current_revision === row.revision &&
        row.state === 'live' &&
        row.phase !== 'deleting' &&
        row.phase !== 'disconnecting' &&
        row.current_choice === row.choice_revision;
      if (!valid || !setRecordRead(db, row.record_id, true, now)) skipped++;
      db.prepare('UPDATE chat_mark_read_records SET done=1 WHERE job_id=? AND record_id=?').run(id, row.record_id);
    }
    db.prepare(
      "UPDATE chat_mark_read_jobs SET processed=processed+?,skipped=skipped+?,state=CASE WHEN EXISTS(SELECT 1 FROM chat_mark_read_records WHERE job_id=? AND done=0) THEN 'running' ELSE 'complete' END WHERE id=?",
    ).run(rows.length, skipped, id, id);
  }).immediate();
  return getChatReadJob(db, id)!;
}
/** Cancels a job that has not finished. There is no resume: a paused or failed job stays until swept. */
export function cancelChatReadJob(db: Db, id: string): ChatReadJob {
  const job = getChatReadJob(db, id);
  if (!job) throw new Error('chat-read-job-missing');
  if (job.state === 'running' || job.state === 'paused' || job.state === 'failed')
    db.prepare("UPDATE chat_mark_read_jobs SET state='cancelled' WHERE id=?").run(id);
  return getChatReadJob(db, id)!;
}
export function pauseInterruptedChatReadJobs(db: Db): void {
  db.prepare("UPDATE chat_mark_read_jobs SET state='paused' WHERE state IN ('preparing','running')").run();
}
export function failChatReadJob(db: Db, id: string): void {
  db.prepare(
    "UPDATE chat_mark_read_jobs SET state='failed',error_code='chat-read-failed' WHERE id=? AND state='running'",
  ).run(id);
}
export function markVisibleChatRecords(db: Db, ids: string[], read: boolean, now: number): string[] {
  if (ids.length > 50) throw new Error('invalid-chat-mark-limit');
  return db
    .transaction(() => {
      const changed = new Set<string>();
      for (const id of new Set(ids)) {
        const row = db.prepare("SELECT account_id,kind FROM source_records WHERE id=? AND state='live'").get(id) as
          { account_id: string; kind: string } | undefined;
        if (!row || !isChatSource(row.kind)) {
          if (!read) throw new Error('chat-message-unavailable');
          continue;
        }
        requireChatAccount(db, row.kind, row.account_id);
        // Explicit unread must not report success for a stale/removed message.
        // Automatic visibility marking still skips records that left its window.
        if (!read) {
          const adapter = CHAT_ADAPTERS[row.kind];
          if (!db.prepare(`SELECT 1 FROM ${adapter.table} m WHERE m.record_id=? AND NOT (${adapter.deleted})`).get(id))
            throw new Error('chat-message-unavailable');
        }
        if (setRecordRead(db, id, read, now)) changed.add(row.account_id);
        else if (!read) throw new Error('chat-message-unavailable');
      }
      return [...changed];
    })
    .immediate();
}
