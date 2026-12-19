import type { ChatSource } from './chat';
import type { MailProvider } from './emailCompose';
import type { InboxConversationRef } from './inboxConversations';

export type NewMessageSend = {
  // A new Teams chat opens its conversation from NewTeamsComposer's confirmed send, never through this request.
  source: Exclude<ChatSource, 'teams'> | MailProvider;
  accountId: string;
  draftId: string;
  attemptId: string;
};

/**
 * `ready`: a part of the send left Brief and Brief knows its conversation (messaging-polish D5). `recordId` is the
 * imported sent message, or null while the conversation is known and the message is not imported yet. Mail is ready
 * only with its Sent record.
 */
export type NewMessageDestination =
  { state: 'waiting' | 'stopped' } | { state: 'ready'; conversation: InboxConversationRef; recordId: string | null };
