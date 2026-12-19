/** Batch the stored evidence of a bounded conversation window. No acquisition and no per-row inspection. */
import type { Db } from '../index';
import type { ChatMessage, SourceConversation } from '../../shared/web/chat';
import { getSourceAccount } from '../source/sourceAccounts';
import { cleanText } from '../source/inspectionHelpers';
import { recordContacts } from '../contacts/recordContacts';
import { CHAT_ADAPTERS } from './adapters/index';
import { reactionRequestsFor, type ReactionRequestRow } from '../reactions/reactionRequests';
import type { ChatFileRow, ChatPartyRow, ChatReactionRow, ChatFactsRow, ChatQuoteRow } from './adapters/detailTypes';

/** Only internal constant table/column clauses are accepted by callers in this module. */
function grouped<T extends { record_id: string }>(db: Db, sql: string, ids: string[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  if (!ids.length) return out;
  const rows = db.prepare(sql.replace('$IDS', ids.map(() => '?').join(','))).all(...ids) as T[];
  for (const row of rows) {
    const held = out.get(row.record_id) ?? [];
    held.push(row);
    out.set(row.record_id, held);
  }
  return out;
}
export function attachChatDetails(db: Db, conversation: SourceConversation, messages: ChatMessage[]): ChatMessage[] {
  const ids = messages.map((m) => m.id),
    contacts = recordContacts(db, ids),
    account = getSourceAccount(db, conversation.accountId);
  const adapter = CHAT_ADAPTERS[conversation.source];
  const details = adapter.details;
  const files = grouped<ChatFileRow>(db, details.attachmentsSql, ids);
  const parties = details.partiesSql
    ? grouped<ChatPartyRow>(db, details.partiesSql, ids)
    : new Map<string, ChatPartyRow[]>();
  const reactions = details.reactionsSql
    ? grouped<ChatReactionRow>(db, details.reactionsSql, ids)
    : new Map<string, ChatReactionRow[]>();
  const facts = grouped<ChatFactsRow>(
    db,
    `SELECT record_id,${details.bodyFormatSql ?? 'body_format'} bodyFormat,normalized_status bodyStatus,${details.factsExtraSql} FROM ${adapter.table} WHERE record_id IN ($IDS)`,
    ids,
  );
  const prepared = details.prepareSlackReactions(db, account.id, facts);
  const pageEmoji = details.preparePageEmoji?.(db, account.id, messages, prepared.reactions) ?? {};
  // The user's reaction requests (add-emoji-reactions-and-picker D2); iMessage takes no reaction.
  const reactionRequests =
    conversation.source === 'imessage' ? new Map<string, ReactionRequestRow[]>() : reactionRequestsFor(db, ids);
  const chat = details.chatSql
    ? (db.prepare(details.chatSql).get(account.id, conversation.nativeConversationId) as Pick<
        ChatFactsRow,
        'chatName' | 'identifier' | 'isGroup' | 'service'
      >)
    : null;
  const quotes = details.quotesSql
    ? grouped<ChatQuoteRow>(db, details.quotesSql, ids)
    : new Map<string, ChatQuoteRow[]>();
  const quoteContacts = recordContacts(
    db,
    [...quotes.values()].flatMap((q) => q.map((r) => r.source_id)),
  );
  const result = messages.map((message): ChatMessage => {
    const m = facts.get(message.id)?.[0];
    if (!m) return { ...message, detail: null };
    const people = contacts.get(message.id),
      sourceFiles = files.get(message.id) ?? [];
    const base = {
      id: message.id,
      accountId: account.id,
      accountLabel: cleanText(account.label ?? account.account_key),
      timestamp: message.timestamp,
      context: message.context,
      title: null,
      preview: message.preview,
      bodyMd: message.bodyMd,
      bodyFormat: m.bodyFormat,
      bodyStatus: m.bodyStatus,
      direction: message.direction,
      enabled: conversation.enabled,
      fields: [
        { label: 'Stored ID', value: message.id },
        { label: 'Native message ID', value: message.nativeId },
      ],
    };
    const detail = details.buildDetail({
      db,
      account,
      conversation,
      message,
      m,
      people,
      sourceFiles,
      parties: parties.get(message.id) ?? [],
      reactions: reactions.get(message.id) ?? [],
      quotes: quotes.get(message.id) ?? [],
      quoteContacts,
      chat,
      slackReactions: prepared.reactions,
      reactionNames: prepared.names,
      pageEmoji,
      reactionRequests,
      base,
    });
    return { ...message, detail };
  });
  // Metadata can be exceptionally large. Explicit expansion is available through the existing one-record reader.
  return boundChatMessagePayload(result);
}
export function boundChatMessagePayload(messages: ChatMessage[]): ChatMessage[] {
  let bytes = 0;
  return messages.map((m) => {
    const size = Buffer.byteLength(JSON.stringify(m));
    if (bytes + size <= 1600000) {
      bytes += size;
      return m;
    }
    const abbreviated = { ...m, detail: null, bodyMd: null, preview: m.preview.slice(0, 256), abbreviated: !m.deleted };
    bytes += Buffer.byteLength(JSON.stringify(abbreviated));
    return abbreviated;
  });
}
