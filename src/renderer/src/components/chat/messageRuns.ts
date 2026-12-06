import type { ChatMessage } from '../../../../shared/web/chat';
export type MessageRunPosition = 'single' | 'first' | 'middle' | 'last';
function sender(message: ChatMessage): string | null {
  if (message.deleted || !message.detail || (message.detail.source === 'slack' && message.detail.system)) return null;
  const senders = message.detail.participants.filter((p) => p.role === 'sender');
  if (senders.length !== 1) return null;
  return senders[0]?.address.trim() || null;
}
function adjacent(a: ChatMessage | undefined, b: ChatMessage | undefined): boolean {
  if (!a || !b) return false;
  const identity = sender(a),
    delta = b.timestamp - a.timestamp;
  return (
    identity !== null &&
    identity === sender(b) &&
    a.conversation.source === b.conversation.source &&
    a.conversation.accountId === b.conversation.accountId &&
    a.conversation.nativeConversationId === b.conversation.nativeConversationId &&
    a.parentId === b.parentId &&
    a.direction === b.direction &&
    Number.isFinite(a.timestamp) &&
    Number.isFinite(b.timestamp) &&
    delta >= 0 &&
    delta <= 300000 &&
    new Date(a.timestamp).toDateString() === new Date(b.timestamp).toDateString()
  );
}
/** Loaded chronological neighbors only; never infer sender identity from a display name. */
export function messageRunPosition(
  messages: readonly ChatMessage[],
  index: number,
  boundaryId?: string,
): MessageRunPosition {
  const current = messages[index];
  if (!current || current.id === boundaryId) return 'single';
  const before = messages[index - 1]?.id !== boundaryId && adjacent(messages[index - 1], current),
    after = messages[index + 1]?.id !== boundaryId && adjacent(current, messages[index + 1]);
  return before ? (after ? 'middle' : 'last') : after ? 'first' : 'single';
}
