import type { Db } from '../index.js';
import { stmt } from '../statements.js';
import { cleanText } from '../source/inspectionHelpers.js';
import type { ChatMessage, SourceConversationRef } from '../../shared/web/chat.js';

/** Add visible reply evidence for the held roots in one ordinary Slack window. */
export function addSlackThreadSummaries(db: Db, ref: SourceConversationRef, messages: ChatMessage[]): void {
  if (ref.source !== 'slack') return;
  const roots = messages.filter((message) => !message.parentId || message.parentId === message.nativeId);
  if (!roots.length) return;
  const rows = stmt(
    db,
    `WITH reply_authors AS (
      SELECT m.thread_ts parentId, (CASE WHEN m.direction='outgoing' THEN 'You'
        ELSE coalesce(nullif(m.sender_name,''),m.sender_user_id) END) name,
        count(*) held,max(m.timestamp) lastReplyAt
      FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
      WHERE m.account_id=@account AND m.conversation_id=@conversation
        AND m.thread_ts IN (SELECT value FROM json_each(@roots)) AND m.ts<>m.thread_ts AND m.system=0
        AND NOT EXISTS(SELECT 1 FROM source_record_lifecycle removed
          WHERE removed.record_id=r.id AND removed.state='deleted-from-brief')
      GROUP BY m.thread_ts,name
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY parentId ORDER BY lastReplyAt DESC,name) rank
      FROM reply_authors
    )
    SELECT parentId,sum(held) held,max(lastReplyAt) lastReplyAt,
      json_group_array(name) FILTER (WHERE name IS NOT NULL AND rank<=3) people
    FROM ranked GROUP BY parentId`,
  ).all({
    account: ref.accountId,
    conversation: ref.nativeConversationId,
    roots: JSON.stringify(roots.map((message) => message.nativeId)),
  }) as Array<{ parentId: string; held: number; lastReplyAt: number; people: string }>;
  const byParent = new Map(rows.map((row) => [row.parentId, row]));
  for (const message of roots) {
    const row = byParent.get(message.nativeId);
    if (row)
      message.slackThread = {
        held: row.held,
        lastReplyAt: row.lastReplyAt,
        people: (JSON.parse(row.people) as string[]).map((name) => cleanText(name).slice(0, 100)),
      };
  }
}
