/** Lightweight presentation descriptors. Runs only in the readonly reader. */
import type { Db } from '../index';
import type { ChatMute, SourceConversationRef } from '../../shared/web/chat';
import { recordContacts } from '../contacts/recordContacts';
import { CHAT_ADAPTERS } from './adapters/index';
import type { ChatCatalogRow } from './adapters/types';

export interface ChatDescriptor extends SourceConversationRef {
  label: string;
  kind: 'channel' | 'private' | 'im' | 'mpim' | 'direct' | 'group';
  archived: number;
  selected: number;
  unavailable: number | null;
  mute: ChatMute;
}
export function chatDescriptor(db: Db, ref: SourceConversationRef): ChatDescriptor {
  const adapter = CHAT_ADAPTERS[ref.source];
  const row = db.prepare(adapter.descriptorSql).get(ref.accountId, ref.nativeConversationId) as
    ChatCatalogRow | undefined;
  if (!row) throw new Error('chat-conversation-missing');
  const latest = adapter.descriptorUsesParties
    ? (db
        .prepare(
          `SELECT m.record_id FROM ${adapter.table} m JOIN source_records r ON r.id=m.record_id AND r.state='live' WHERE m.account_id=? AND m.${adapter.conversation}=? ORDER BY m.timestamp DESC,m.record_id DESC LIMIT 1`,
        )
        .pluck()
        .get(ref.accountId, ref.nativeConversationId) as string | undefined)
    : undefined;
  const parties = latest ? recordContacts(db, [latest]).get(latest) : undefined;
  return {
    ...ref,
    label: adapter.descriptorLabel(db, ref, row, parties),
    kind: row.kind,
    archived: row.archived,
    selected: row.selected,
    unavailable: row.unavailable,
    mute: adapter.descriptorMute(row),
  };
}
