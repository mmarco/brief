/**
 * The Chat unread candidates a Mark read job snapshots (`chatReadJobs.ts`). The Chat Unread page and its list read
 * are retired: Unread is an Inbox filter (consolidate-inbox-filters).
 */
import type { Db } from '../index';
import type { ChatScope } from '../../shared/web/chat';
import { chatScopeAccounts } from './chatLocalState';
import { CHAT_ADAPTERS } from './chatConversations';
import { readStateParams, unreadWalks } from '../inbox/recordReadState';
import { INBOX_FEED_SOURCES, type InboxSource } from '../../shared/web/sourceInspection';

const inboxSource = (source: string): source is InboxSource =>
  (INBOX_FEED_SOURCES as readonly string[]).includes(source);

/**
 * The shared indexed candidate walks, without Inbox membership. UNION deduplicates local/provider overlap. Each chat
 * account uses a numbered `@account` and the same calendar bounds for the snapshot.
 */
export function chatUnreadCandidates(
  db: Db,
  scope: ChatScope,
  now = Date.now(),
): { sql: string; params: Record<string, string | number> } {
  const sql: string[] = [],
    params: Record<string, string | number> = {};
  chatScopeAccounts(db, scope).forEach((account, index) => {
    const adapter = CHAT_ADAPTERS[account.source];
    for (const [key, value] of Object.entries(readStateParams(account.id, now)))
      params[key === 'account' ? `${key}${index}` : key] = value;
    // A chat source that is not yet an Inbox source (Teams until task 5.3) walks its account with its own unread rule.
    const walks = inboxSource(account.source)
      ? unreadWalks(account.source)
      : [{ index: null, where: `m.account_id=@account AND ${adapter.unreadSql}=1` }];
    for (const walk of walks)
      sql.push(`SELECT m.record_id id,m.account_id accountId,'${account.source}' source,m.${adapter.conversation} nativeConversationId,m.timestamp,r.revision
      FROM ${adapter.table} m ${walk.index ? `INDEXED BY ${walk.index}` : ''} JOIN source_records r ON r.id=m.record_id AND r.state='live'
      WHERE ${walk.where.replaceAll('@account', `@account${index}`)}`);
  });
  return {
    sql: sql.length
      ? sql.join(' UNION ')
      : 'SELECT NULL id,NULL accountId,NULL source,NULL nativeConversationId,NULL timestamp,NULL revision WHERE 0',
    params,
  };
}
