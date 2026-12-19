import { brief } from './brief.js';
import { conversationHref, type ChatRecordTarget, type SourceConversationRef } from '../../../shared/web/chat';
import type { WhatsappQuoteRef } from '../../../shared/web/whatsappSend';

/**
 * Resolve only on explicit activation; stored IDs never become guessed native IDs. Slack and iMessage reply on the
 * canonical parent (a root parents its own thread); WhatsApp replies on the conversation with the exact quote.
 */
export async function messageReplyTarget(
  recordId: string,
  expected?: Pick<SourceConversationRef, 'source' | 'accountId'>,
): Promise<{ conversation: SourceConversationRef; parentId: string | null; whatsappQuote?: WhatsappQuoteRef }> {
  const target: ChatRecordTarget | null = await brief().chatRecordTarget(recordId);
  if (
    !target ||
    target.messageId !== recordId ||
    (expected &&
      (target.conversation.source !== expected.source || target.conversation.accountId !== expected.accountId))
  )
    throw new Error('message-unavailable');
  const row = (await brief().chatSelectedMessages(target.conversation, [recordId])).find(
    (m) =>
      m.id === recordId &&
      !m.deleted &&
      m.conversation.source === target.conversation.source &&
      m.conversation.accountId === target.conversation.accountId &&
      m.conversation.nativeConversationId === target.conversation.nativeConversationId,
  );
  if (!row) throw new Error('message-unavailable');
  if (target.conversation.source === 'whatsapp') {
    const quote = target.whatsappQuote;
    if (
      !quote ||
      quote.accountId !== target.conversation.accountId ||
      quote.chatJid !== target.conversation.nativeConversationId ||
      quote.recordId !== recordId
    )
      throw new Error('message-unavailable');
    return { conversation: target.conversation, parentId: null, whatsappQuote: quote };
  }
  // A Teams chat has no threads: Reply writes in the chat. A channel post or reply opens its thread.
  if (
    target.conversation.source === 'teams' &&
    row.detail?.source === 'teams' &&
    row.detail.conversation.kind !== 'channel'
  )
    return { conversation: target.conversation, parentId: null };
  return { conversation: target.conversation, parentId: target.parentId ?? row.nativeId };
}

/** The Chat page destination of a message's Reply (hosts without a reader reply box). */
export async function messageReplyDestination(
  recordId: string,
  expected?: Pick<SourceConversationRef, 'source' | 'accountId'>,
): Promise<{ href: string; whatsappQuote?: ChatRecordTarget['whatsappQuote'] }> {
  const { conversation, parentId, whatsappQuote } = await messageReplyTarget(recordId, expected);
  return whatsappQuote
    ? { href: conversationHref(conversation, recordId), whatsappQuote }
    : { href: conversationHref(conversation, recordId, parentId ?? undefined) };
}

export async function messageReplyHref(
  recordId: string,
  expected?: Pick<SourceConversationRef, 'source' | 'accountId'>,
): Promise<string> {
  return (await messageReplyDestination(recordId, expected)).href;
}
