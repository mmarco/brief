import type { ChatDraft, ChatDraftTarget, SourceConversationRef } from '../../../shared/web/chat';

/** Display metadata never changes the persisted destination or reviewed direct address. */
export function chatDestinationLabel(
  target: ChatDraftTarget,
  draft: ChatDraft | null,
  label: { conversation: SourceConversationRef; label: string } | null,
): string {
  if (draft?.imessagePreparation?.target.kind === 'direct') return draft.imessagePreparation.target.address;
  const active = draft ?? target;
  if (
    active.nativeConversationId &&
    label?.label.trim() &&
    label.conversation.source === active.source &&
    label.conversation.accountId === active.accountId &&
    label.conversation.nativeConversationId === active.nativeConversationId
  )
    return label.label.trim();
  return draft?.nativeConversationId ?? target.nativeConversationId ?? 'Choose one destination';
}
