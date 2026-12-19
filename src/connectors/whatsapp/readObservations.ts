import { hasReadStatus } from '../../shared/web/inboxDateRange';
import { whatsappNativeKey } from '../../source/contract';
import type { WhatsappPageChat } from './source-client';

export function whatsappReadObservations(
  chat: WhatsappPageChat,
  observedAt: number,
): Array<{ nativeKey: string; read: boolean; observedAt: number }> {
  if (chat.kind === 'skip' || chat.unreadCount !== 0 || !chat.readBoundary || !chat.coveredIncomingIds) return [];
  if (!hasReadStatus(chat.readBoundary.at * 1000, observedAt)) return [];
  if (!chat.coveredIncomingIds.includes(chat.readBoundary.msgId)) return [];
  return chat.coveredIncomingIds.map((id) => ({
    nativeKey: whatsappNativeKey(chat.jid, id),
    read: true,
    observedAt,
  }));
}
