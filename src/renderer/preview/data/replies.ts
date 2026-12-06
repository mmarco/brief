/**
 * Reply and draft state for the open views: no saved drafts, no send accounts, no reply channels, no name
 * suggestions, no iMessage send batches and no Ask chats about a person. Screens show their empty states.
 */
import type { PreviewHandlers } from '../bridge.js';

export const replyHandlers: PreviewHandlers = {
  chatDraftForConversation: () => null,
  imessageBatches: () => ({ items: [], nextCursor: null }),
  emailThreadReplyDrafts: () => [],
  composeAccounts: () => [],
  composeReplyPreview: () => ({ to: '', cc: '', subject: '', names: {} }),
  contactReplyChannels: () => [],
  contactAskChats: () => [],
  contactNameSuggestions: () => [],
};
