import { chatStartProviderUnreadSql, withLocalReadChoice } from './readSql';
import type { ChatSourceAdapter } from './types';

const incoming = "m.direction='incoming'";
const providerUnreadSql = chatStartProviderUnreadSql(incoming, false);

/** Native WhatsApp Inbox and attention facts without reader dependencies. */
export const whatsappInboxFacts = {
  unreadSql: withLocalReadChoice(providerUnreadSql),
  providerUnreadSql,
  // A message deleted at source is historical, never an active Inbox item (retain-deleted-source-records,
  // inbox-membership "Chat Inbox contains incoming messages").
  inboxWhere: `${incoming} AND m.deleted_at IS NULL`,
  messageFacts: {
    direct: `EXISTS(SELECT 1 FROM whatsapp_chats ch WHERE ch.account_id=m.account_id AND ch.chat_jid=m.chat_jid AND ch.kind='direct')`,
    group: `EXISTS(SELECT 1 FROM whatsapp_chats ch WHERE ch.account_id=m.account_id AND ch.chat_jid=m.chat_jid AND ch.kind='group')`,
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
