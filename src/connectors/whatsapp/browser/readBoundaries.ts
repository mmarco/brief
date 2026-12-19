import type { WhatsappPageChat } from '../source-client';

/** Keep only exact zero-count chat snapshots that stayed unchanged across acquisition. */
export function stableReadBoundaries(
  before: readonly WhatsappPageChat[],
  after: readonly WhatsappPageChat[],
): WhatsappPageChat[] {
  const counts = new Map<string, number>();
  for (const chat of [...before, ...after]) counts.set(chat.jid, (counts.get(chat.jid) ?? 0) + 1);
  const later = new Map(after.map((chat) => [chat.jid, chat]));
  return before.filter((chat) => {
    const current = later.get(chat.jid);
    return (
      counts.get(chat.jid) === 2 &&
      chat.unreadCount === 0 &&
      current?.unreadCount === 0 &&
      chat.readBoundary !== undefined &&
      current.readBoundary !== undefined &&
      chat.pageJid === current.pageJid &&
      chat.mark === current.mark &&
      chat.readBoundary.msgId === current.readBoundary.msgId &&
      chat.readBoundary.at === current.readBoundary.at &&
      JSON.stringify(chat.coveredIncomingIds) === JSON.stringify(current.coveredIncomingIds)
    );
  });
}
