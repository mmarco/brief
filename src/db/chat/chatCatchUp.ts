/**
 * The Chat unread candidates a Mark read job snapshots (`chatReadJobs.ts`). The Chat Unread page and its list read
 * are retired: Unread is an Inbox filter (consolidate-inbox-filters).
 */
import type { Db } from '../index';
import type { ChatScope } from '../../shared/web/chat';
import { chatScopeAccounts } from './chatLocalState';
import { CHAT_ADAPTERS } from './chatConversations';
import { readStateParams, unreadWalks } from '../inbox/recordReadState';

/**
 * The shared indexed candidate walks, without Inbox membership. UNION deduplicates local/provider overlap. Each chat
 * account's walk reads its own fixed unread start through its numbered `@account`, so the snapshot takes no clock.
 */
export function chatUnreadCandidates(
  db: Db,
  scope: ChatScope,
): { sql: string; params: Record<string, string | number> } {
  const sql: string[] = [],
    params: Record<string, string | number> = {};
  chatScopeAccounts(db, scope).forEach((account, index) => {
    const adapter = CHAT_ADAPTERS[account.source];
    for (const [key, value] of Object.entries(readStateParams(account.id))) params[`${key}${index}`] = value;
    for (const walk of unreadWalks(account.source))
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
