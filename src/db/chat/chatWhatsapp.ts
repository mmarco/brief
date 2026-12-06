import type { Db } from '../index';
import type { SourceConversationRef } from '../../shared/web/chat';
/** A quote resolves only in its actual account/chat, never by globally coincident message IDs. */
export function whatsappQuoteRecord(db: Db, ref: SourceConversationRef, nativeId: string): string | null {
  return (
    (db
      .prepare('SELECT record_id FROM whatsapp_messages WHERE account_id=? AND chat_jid=? AND message_id=?')
      .pluck()
      .get(ref.accountId, ref.nativeConversationId, nativeId) as string | undefined) ?? null
  );
}
