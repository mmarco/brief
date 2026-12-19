import { withLocalReadChoice } from './readSql';
import type { ChatSourceAdapter } from './types';

const incoming = "m.direction='incoming'";
/** Teams marks a message read or unread only in a verified observation; a message without that fact is read. */
const providerUnreadSql = `(${incoming} AND m.payload IS NOT NULL AND coalesce(
 (SELECT 1-o.read FROM chat_read_observations o WHERE o.record_id=m.record_id),
 json_extract(m.payload,'$.message.read')=0,0))`;

const chat = `EXISTS(SELECT 1 FROM teams_conversations tc WHERE tc.account_id=m.account_id AND tc.conversation=m.conversation
  AND tc.kind IN ('direct','group','meeting'))`;
/** The Brief follow choice of the discussion of the channel reply `m`: 1 followed, 0 unfollowed. */
const followChoice = (
  followed: 0 | 1,
): string => `EXISTS(SELECT 1 FROM chat_follow_overrides o WHERE o.account_id=m.account_id
  AND o.source='teams' AND o.conversation_id=m.conversation AND o.parent_id=m.parent AND o.followed=${followed})`;
const participation = `JOIN source_records er ON er.id=earlier.record_id AND er.state='live'
  WHERE earlier.account_id=m.account_id AND earlier.conversation=m.conversation
    AND (earlier.direction='outgoing' OR earlier.mentions_self=1)`;
/**
 * The user follows the discussion of the channel reply `m` by taking part: a held live message of the discussion that
 * the user sent or that mentions the user, at any time. This is the automatic relevance of the Teams Threads view
 * (teamsRelevantRoots). Replies are sought by their parent over teams_thread and the root by its unique message key:
 * two terms, because one OR of both seeks only on (account, conversation) and walks the channel for each candidate.
 */
const participationReason = `(EXISTS(SELECT 1 FROM teams_messages earlier INDEXED BY teams_thread ${participation}
    AND earlier.parent=m.parent)
  OR EXISTS(SELECT 1 FROM teams_messages earlier ${participation} AND earlier.message=m.parent AND earlier.parent IS NULL))`;
/**
 * Teams Inbox membership (inbox-membership delta), Slack's rule (slackInbox.ts) on Teams facts: every received message
 * of a direct, group or meeting chat. A channel message only when it mentions the user (verified, as `mentions_self`
 * holds only verified mentions), or when it is a reply in a discussion that the user follows. Teams gives no follow
 * evidence, so Brief reads the follow as the Teams Threads view does: the user followed the discussion in Brief, or
 * started it, replied in it or is mentioned in it, and did not unfollow it in Brief. The user's own messages are never
 * received.
 */
const inboxWhere = `${incoming} AND (${chat} OR m.mentions_self=1
  OR (m.parent IS NOT NULL AND NOT ${followChoice(0)} AND (${followChoice(1)} OR ${participationReason})))`;

/** Held Teams membership, read and direction facts without reader dependencies (unify-teams-shared-surfaces D5, D6). */
export const teamsInboxFacts = {
  unreadSql: withLocalReadChoice(providerUnreadSql),
  providerUnreadSql,
  inboxWhere,
  messageFacts: {
    direct: `EXISTS(SELECT 1 FROM teams_conversations tc WHERE tc.account_id=m.account_id AND tc.conversation=m.conversation AND tc.kind='direct')`,
    group: `EXISTS(SELECT 1 FROM teams_conversations tc WHERE tc.account_id=m.account_id AND tc.conversation=m.conversation AND tc.kind IN ('group','meeting'))`,
    mentions: 'm.mentions_self=1',
  },
  attentionIncomingSql: incoming,
  attentionIncompleteSql: [],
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
