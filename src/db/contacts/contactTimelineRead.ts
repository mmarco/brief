import { CHAT_PAGE_SIZE, isChatSource, type ChatMessage, type SourceConversationRef } from '../../shared/web/chat.js';
import type { ContactInteraction, ContactInteractionPage } from '../../shared/web/types.js';
import { CHAT_ADAPTERS, readSelectedChatMessages } from '../chat/chatConversations.js';
import { chatDescriptor } from '../chat/chatLabels.js';
import { INBOX_NATIVE_COLUMN, INBOX_TABLE } from '../inbox/inboxIdentity.js';
import type { Db } from '../index.js';
import { getSourceAccount, sourceAccountIds } from '../source/sourceAccounts.js';
import { stmt } from '../statements.js';
import { resolveContactId } from './contactClustering.js';
import { contactExchangeRecordSql, contactHasRecord, listContactInteractions } from './contactRelations.js';

/** Hydrate only the selected Contact page with the native presentation facts used by Chat and Inbox. */
export function readContactTimeline(
  db: Db,
  requestedId: string,
  opts: Parameters<typeof listContactInteractions>[2],
): ContactInteractionPage {
  if (opts.scope !== 'exchanges') return listContactInteractions(db, requestedId, opts);
  return db.transaction(() => {
    const contactId = resolveContactId(db, requestedId);
    const page = listContactInteractions(db, contactId, opts);
    const groups = new Map<string, { ref: SourceConversationRef; rows: ContactInteraction[] }>();
    for (const row of page.items) {
      const { source, accountId } = row;
      if (source !== 'gmail' && source !== 'apple-mail' && source !== 'outlook-mail' && !isChatSource(source)) continue;
      const nativeId = stmt(
        db,
        `SELECT nullif(${INBOX_NATIVE_COLUMN[source]},'') FROM ${INBOX_TABLE[source]} WHERE record_id=? AND account_id=?`,
      )
        .pluck()
        .get(row.recordId, accountId) as string | null | undefined;
      const account = getSourceAccount(db, accountId);
      const suffix = sourceAccountIds(db, source).length > 1 ? ` · ${account.label || account.account_key}` : '';
      row.conversationKey = JSON.stringify([source, accountId, nativeId ?? row.recordId]);
      if (!isChatSource(source)) {
        row.conversationLabel = `${row.title || 'Email thread'}${suffix}`;
        continue;
      }
      const adapter = CHAT_ADAPTERS[source];
      if (!nativeId || !stmt(db, adapter.descriptorSql).get(accountId, nativeId)) {
        row.conversationLabel = `Conversation title unavailable${suffix}`;
        continue;
      }
      const ref = { source, accountId, nativeConversationId: nativeId };
      const group = groups.get(row.conversationKey);
      if (group) group.rows.push(row);
      else groups.set(row.conversationKey, { ref, rows: [row] });
    }
    for (const { ref, rows } of groups.values()) {
      const descriptor = chatDescriptor(db, ref);
      const account = getSourceAccount(db, ref.accountId);
      const suffix = sourceAccountIds(db, ref.source).length > 1 ? ` · ${account.label || account.account_key}` : '';
      const name = descriptor.label || 'Conversation title unavailable';
      const label =
        descriptor.kind === 'channel' || descriptor.kind === 'private'
          ? '#' + name.replace(/^#/, '')
          : descriptor.kind === 'direct' || descriptor.kind === 'im'
            ? `DM with ${name}`
            : descriptor.kind === 'mpim'
              ? `Group DM with ${name}`
              : `Group · ${name}`;
      const now = Date.now();
      for (let start = 0; start < rows.length; start += CHAT_PAGE_SIZE) {
        const batch = rows.slice(start, start + CHAT_PAGE_SIZE);
        const details = new Map(
          readSelectedChatMessages(
            db,
            ref,
            batch.map((row) => row.recordId),
            now,
            { withoutSlackSummary: true },
          ).map((message) => [message.id, message]),
        );
        for (const row of batch) {
          row.conversationLabel = label + suffix;
          const message = details.get(row.recordId);
          if (!message) continue;
          row.chatMessage = scopedPresentation(db, contactId, row, message);
          if (message.conversation.source === 'slack') {
            const summary = slackReplySummary(db, contactId, message);
            row.chatMessage.replyCount = summary?.held ?? 0;
            if (summary) row.slackThread = summary;
          }
        }
      }
    }
    return page;
  })();
}

function scopedPresentation(db: Db, contactId: string, row: ContactInteraction, message: ChatMessage): ChatMessage {
  const bodyMd = message.bodyMd === null ? null : row.excerpt;
  let detail = message.detail && { ...message.detail, bodyMd };
  if (detail?.source === 'whatsapp' && detail.quoted) {
    const quote = stmt(db, 'SELECT record_id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND message_id=?')
      .pluck()
      .get(row.accountId, message.conversation.nativeConversationId, detail.quoted.messageId) as string | undefined;
    if (!quote || !contactHasRecord(db, contactId, quote, 'exchanges')) {
      detail = {
        ...detail,
        quoted: { ...detail.quoted, sender: null, senderAddress: null, senderContact: null, preview: null },
      };
    }
  }
  return { ...message, detail, bodyMd, abbreviated: row.excerptTruncated || message.abbreviated };
}

function slackReplySummary(db: Db, contactId: string, message: ChatMessage): ContactInteraction['slackThread'] {
  const { accountId, nativeConversationId } = message.conversation;
  const parentId = message.parentId ?? message.nativeId;
  const eligible = contactExchangeRecordSql(db, 'm.record_id', '@contactId');
  const params = { account: accountId, conversation: nativeConversationId, parentId, contactId };
  if (
    parentId !== message.nativeId &&
    stmt(
      db,
      `SELECT 1 FROM slack_messages m WHERE m.account_id=@account AND m.conversation_id=@conversation
      AND m.ts=@parentId AND ${eligible}`,
    ).get(params)
  )
    return undefined;
  const stats = stmt(
    db,
    `SELECT count(*) held,max(m.timestamp) lastReplyAt,
    max(m.direction='incoming') incoming,max(m.direction='outgoing') outgoing
    FROM slack_messages m WHERE m.account_id=@account AND m.conversation_id=@conversation AND m.thread_ts=@parentId
    AND m.ts<>@parentId AND ${eligible}`,
  ).get(params) as {
    held: number;
    lastReplyAt: number | null;
    incoming: number | null;
    outgoing: number | null;
  };
  if (!stats.held) return undefined;
  const contact = stmt(db, 'SELECT display_name FROM contacts WHERE id=?').pluck().get(contactId) as string | undefined;
  return {
    held: stats.held,
    people: [...(stats.incoming ? [contact || 'Contact'] : []), ...(stats.outgoing ? ['You'] : [])],
    lastReplyAt: stats.lastReplyAt,
  };
}
