import { MENTIONED_RECORDS_SQL } from '../../inbox/recordMentions';
import { SLACK_CHAT_MENTION_POLICY } from '../../../shared/node/slackChatMentions';
import { withLocalReadChoice } from './readSql';
import type { ChatSourceAdapter } from './types';

const incomingLive = "m.direction='incoming' AND m.system=0";
export const SLACK_DIRECT_MENTION_SQL = 'm.mentions_self=1';
/** Slack's thread read point wins over its conversation read point. */
const providerUnreadSql = `(${incomingLive} AND m.ts > coalesce(
  (SELECT st.last_read FROM slack_threads st WHERE st.account_id=m.account_id AND st.conversation_id=m.conversation_id
    AND st.thread_ts=m.thread_ts AND m.thread_ts IS NOT NULL AND m.thread_ts<>m.ts AND st.last_read IS NOT NULL),
  (SELECT sc.last_read FROM slack_conversations sc WHERE sc.account_id=m.account_id AND sc.conversation_id=m.conversation_id),
  '9999999999.999999'))`;
// D118: a star outranks a mute; VIPs and followed replies need an unmuted conversation.
const inboxWhere = `${incomingLive} AND (
    m.conversation_kind IN ('im','mpim') OR ${SLACK_DIRECT_MENTION_SQL}
    OR EXISTS (SELECT 1 FROM slack_conversations sc WHERE sc.account_id=m.account_id AND sc.conversation_id=m.conversation_id AND sc.starred=1)
    OR (NOT EXISTS (SELECT 1 FROM slack_conversations sc WHERE sc.account_id=m.account_id AND sc.conversation_id=m.conversation_id AND sc.muted=1)
      AND (EXISTS (SELECT 1 FROM slack_vip_users v WHERE v.account_id=m.account_id AND v.user_id=m.sender_user_id)
        OR (m.thread_ts IS NOT NULL AND m.thread_ts<>m.ts AND EXISTS (SELECT 1 FROM slack_threads st
          WHERE st.account_id=m.account_id AND st.conversation_id=m.conversation_id AND st.thread_ts=m.thread_ts AND st.subscribed=1)))))`;
function broadcastFactSql(): string {
  return `SELECT f.broadcast_mask FROM slack_chat_mentions f JOIN source_records r ON r.id=f.record_id
  WHERE f.record_id=m.record_id AND f.account_id=m.account_id AND f.conversation_id=m.conversation_id AND f.ts=m.ts
   AND f.revision=r.revision AND f.input_hash=r.input_hash AND f.policy=${SLACK_CHAT_MENTION_POLICY}`;
}

/** Held Slack membership, attention and provider read facts. */
export const slackInboxFacts = {
  unreadSql: withLocalReadChoice(providerUnreadSql),
  providerUnreadSql,
  inboxWhere,
  messageFacts: {
    direct: "m.conversation_kind='im'",
    group: "m.conversation_kind='mpim'",
    mentions: `m.record_id IN (${MENTIONED_RECORDS_SQL})`,
    broadcasts: `m.conversation_kind IN ('channel','private') AND coalesce((${broadcastFactSql()}),0)>0`,
    replies: `(m.thread_ts IS NOT NULL AND m.thread_ts<>m.ts AND EXISTS(SELECT 1 FROM slack_messages earlier JOIN source_records er ON er.id=earlier.record_id
   WHERE earlier.account_id=m.account_id AND earlier.conversation_id=m.conversation_id AND coalesce(earlier.thread_ts,earlier.ts)=m.thread_ts
    AND earlier.direction='outgoing' AND earlier.system=0 AND er.state='live' AND earlier.ts<m.ts))`,
  },
  attentionIncomingSql: incomingLive,
  attentionIncompleteSql: [
    `(m.conversation_kind IN ('channel','private') AND (${broadcastFactSql()}) IS NULL)`,
    `(m.thread_ts IS NOT NULL AND m.thread_ts<>m.ts AND NOT EXISTS(SELECT 1 FROM slack_messages root JOIN source_records rr ON rr.id=root.record_id WHERE root.account_id=m.account_id AND root.conversation_id=m.conversation_id AND root.ts=m.thread_ts AND rr.state='live'))`,
  ],
  // The user's own sent message: Brief's Sent rule (inboxSentRule.ts) and the Chat readers' direction.
  outgoingWhere: "m.direction='outgoing'",
} satisfies Pick<
  ChatSourceAdapter,
  | 'unreadSql'
  | 'providerUnreadSql'
  | 'inboxWhere'
  | 'messageFacts'
  | 'attentionIncomingSql'
  | 'attentionIncompleteSql'
  | 'outgoingWhere'
>;
