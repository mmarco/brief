/**
 * The message table of each chat source as its chat read uses it: the table, the conversation, native ID, order and
 * parent columns, and the SQL mark of a message deleted at the source. This module imports nothing, so a low-level
 * module (the reaction journal) can read the tables without the chat and Contact modules' import graph.
 */
export const SLACK_CHAT = {
  table: 'slack_messages',
  conversation: 'conversation_id',
  native: 'ts',
  order: 'ts',
  parent: 'thread_ts',
  deleted: '0',
} as const;

export const WHATSAPP_CHAT = {
  table: 'whatsapp_messages',
  conversation: 'chat_jid',
  native: 'message_id',
  order: 'timestamp',
  parent: 'quoted_message_id',
  deleted: 'm.deleted_at IS NOT NULL',
} as const;
