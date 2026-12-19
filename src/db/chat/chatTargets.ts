import type { Db } from '../index';
import { getSourceRecord } from '../source/sourceRecords';
import { getSourceConnection, phaseHidden } from '../source/sourceAccounts';
import { requireConversation } from './chatLocalState';
import { CHAT_ADAPTERS } from './chatConversations';
import { imessageDiscussionRoot } from './chatImessage';
import { isChatSource, type ChatRecordTarget, type SourceConversationRef } from '../../shared/web/chat';
import { prepareWhatsappQuote } from '../whatsapp/whatsappReplyTarget';
export function chatRecordTarget(db: Db, id: string): ChatRecordTarget | null {
  const record = getSourceRecord(db, id);
  if (
    !record ||
    record.state !== 'live' ||
    !isChatSource(record.kind) ||
    phaseHidden(getSourceConnection(db, record.account_id).phase)
  )
    return null;
  const adapter = CHAT_ADAPTERS[record.kind];
  const row = db
    .prepare(
      `SELECT m.${adapter.conversation} conversation,m.${adapter.native} nativeId,${adapter.parent === 'coalesce(m.thread_originator_guid,m.reply_to_guid)' ? adapter.parent : 'm.' + adapter.parent} parentId FROM ${adapter.table} m WHERE m.record_id=?`,
    )
    .get(id) as { conversation: string; nativeId: string; parentId: string | null } | undefined;
  if (!row) return null;
  const conversation = { source: record.kind, accountId: record.account_id, nativeConversationId: row.conversation };
  requireConversation(db, conversation);
  const parentId =
    record.kind === 'whatsapp' || !row.parentId || row.parentId === row.nativeId
      ? null
      : record.kind === 'imessage'
        ? imessageDiscussionRoot(db, conversation, row.nativeId).root
        : row.parentId;
  let whatsappQuote: NonNullable<ChatRecordTarget['whatsappQuote']> | null = null;
  if (record.kind === 'whatsapp') {
    try {
      whatsappQuote = prepareWhatsappQuote(db, id);
    } catch {
      whatsappQuote = null;
    }
  }
  return { conversation, messageId: id, parentId, ...(record.kind === 'whatsapp' ? { whatsappQuote } : {}) };
}
export function chatNativeRecord(db: Db, conversation: SourceConversationRef, nativeId: string): string | null {
  requireConversation(db, conversation);
  const adapter = CHAT_ADAPTERS[conversation.source];
  return (
    (db
      .prepare(
        `SELECT m.record_id FROM ${adapter.table} m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=? AND m.${adapter.conversation}=? AND m.${adapter.native}=?`,
      )
      .pluck()
      .get(conversation.accountId, conversation.nativeConversationId, nativeId) as string | undefined) ?? null
  );
}

/**
 * A Teams conversation link, in the shared form or in the form from before unify-teams-shared-surfaces. The earlier
 * form names the Microsoft account key and the native message; the shared form names the Teams source account and the
 * message record. This is the one place that converts between them: the answer names the source account for the
 * shared Chat reads and the Microsoft key for the Teams action owner. Null when no Teams account matches.
 */
export function teamsConversationLink(
  db: Db,
  link: { accountId: string; nativeConversationId: string; message: string | null },
): { conversation: SourceConversationRef; messageId: string | null; accountKey: string } | null {
  const account = db
    .prepare("SELECT id,account_key accountKey FROM source_accounts WHERE source='teams' AND (id=? OR account_key=?)")
    .get(link.accountId, link.accountId) as { id: string; accountKey: string } | undefined;
  if (!account) return null;
  const conversation: SourceConversationRef = {
    source: 'teams',
    accountId: account.id,
    nativeConversationId: link.nativeConversationId,
  };
  requireConversation(db, conversation);
  const messageId =
    link.message === null
      ? null
      : (chatNativeRecord(db, conversation, link.message) ??
        (db
          .prepare(
            `SELECT m.record_id FROM teams_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
            WHERE m.record_id=? AND m.account_id=? AND m.conversation=?`,
          )
          .pluck()
          .get(link.message, account.id, link.nativeConversationId) as string | undefined) ??
        null);
  return { conversation, messageId, accountKey: account.accountKey };
}
