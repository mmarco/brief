/**
 * The Inbox source tables, conversation identity and held-row predicate. A leaf: it imports no db owner and no chat
 * adapter, so the db owners that build conversation sets (contactRelations.ts, sourceAttachments.ts) use it without
 * an import cycle. inboxMembership.ts re-exports these names for its other importers.
 */
import type { InboxSource } from '../../shared/web/sourceInspection';

export const INBOX_TABLE: Record<InboxSource, string> = {
  gmail: 'gmail_messages',
  'apple-mail': 'apple_mail_messages',
  'outlook-mail': 'outlook_mail_messages',
  imessage: 'imessage_messages',
  whatsapp: 'whatsapp_messages',
  slack: 'slack_messages',
  teams: 'teams_messages',
};

/** Each source's native conversation column: an Inbox conversation's identity when set, else the record's own. */
export const INBOX_NATIVE_COLUMN: Record<InboxSource, string> = {
  gmail: 'thread_id',
  'apple-mail': 'thread_id',
  // Outlook's conversationId.
  'outlook-mail': 'thread_id',
  imessage: 'chat_guid',
  whatsapp: 'chat_jid',
  slack: 'conversation_id',
  teams: 'conversation',
};

/**
 * SQL: the Inbox conversation identity of the source row `alias` in its account, the value every Inbox read groups
 * and selects conversations by.
 */
export const inboxIdentitySql = (source: InboxSource, alias = 'm'): string =>
  `coalesce(nullif(${alias}.${INBOX_NATIVE_COLUMN[source]},''),${alias}.record_id)`;

/**
 * Held rows of `alias` only: a live source record (never one pending deletion), for Slack no system message, for
 * Outlook Mail a held folder (context never shows Junk Email or Deleted Items), and for Teams a reachable conversation.
 */
export function inboxHeldWhere(source: InboxSource, alias = 'm'): string {
  return `EXISTS (SELECT 1 FROM source_records sr WHERE sr.id=${alias}.record_id AND sr.state='live')${sourceHeldWhere(source, alias)}`;
}
export function sourceHeldWhere(source: InboxSource, alias: string): string {
  if (source === 'slack') return ` AND ${alias}.system=0`;
  if (source === 'outlook-mail') return ` AND ${alias}.held=1`;
  // A Teams message of a conversation the account can no longer reach is not shown (teamsInspection.ts SHOWN).
  if (source === 'teams')
    return ` AND EXISTS (SELECT 1 FROM teams_conversations tc WHERE tc.account_id=${alias}.account_id AND tc.conversation=${alias}.conversation AND tc.accessible=1)`;
  return '';
}

/** An account of an Inbox source. */
export interface InboxAccount {
  id: string;
  source: InboxSource;
}
