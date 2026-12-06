import { chatStartProviderUnreadSql, withLocalReadChoice } from './readSql';
import type { ChatSourceAdapter } from './types';

const incoming = "m.direction='incoming'";
const providerUnreadSql = chatStartProviderUnreadSql(incoming);

/** Native iMessage Inbox and attention facts without reader dependencies. */
export const imessageInboxFacts = {
  unreadSql: withLocalReadChoice(providerUnreadSql),
  providerUnreadSql,
  inboxWhere: incoming,
  messageFacts: {
    direct: `EXISTS(SELECT 1 FROM imessage_chats ch WHERE ch.account_id=m.account_id AND ch.chat_guid=m.chat_guid AND ch.is_group=0)`,
    group: `EXISTS(SELECT 1 FROM imessage_chats ch WHERE ch.account_id=m.account_id AND ch.chat_guid=m.chat_guid AND ch.is_group=1)`,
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
