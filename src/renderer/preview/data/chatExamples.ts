import type { ChatMessage, ChatThread, SourceConversation } from '../../../shared/web/chat';
import type { PreviewHandlers } from '../bridge';
import type { SlackSendAttempt } from '../../../shared/web/slackSend';
import { NOW } from './cast';
export const slackAttempt: SlackSendAttempt = {
  id: 'attempt',
  accountId: 'account',
  generation: 1,
  teamId: 'T1',
  selfId: 'U1',
  draftId: 'draft',
  draftRevision: 2,
  predecessorId: null,
  nativeConversationId: 'C1',
  parentId: null,
  body: 'Exact saved text',
  composition: null,
  payload: 'Exact saved text',
  payloadDigest: 'a'.repeat(64),
  clientMessageId: 'client',
  state: 'uncertain',
  error: 'transport-unknown',
  retryAfter: null,
  receipt: null,
  published: false,
  createdAt: 1,
  updatedAt: 1,
};
export const conversation: SourceConversation = {
  source: 'slack',
  accountId: 'preview-slack',
  nativeConversationId: 'channel-design',
  label: 'Design updates',
  kind: 'channel',
  newest: NOW,
  count: 3,
  unread: 1,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
};
export const message: ChatMessage = {
  id: 'preview-slack-design',
  nativeId: 'preview-message',
  conversation,
  timestamp: NOW,
  order: '1',
  direction: 'incoming',
  context: 'work',
  preview: 'The design notes are ready.',
  bodyMd: 'The design notes are ready.',
  abbreviated: false,
  deleted: false,
  unread: true,
  who: null,
  parentId: null,
  replyCount: 2,
  detail: null,
};
export const thread: ChatThread = {
  ...conversation,
  conversation,
  parentId: message.nativeId,
  preview: message.preview,
  newest: NOW,
  replies: 2,
  unread: 1,
  followed: true,
  followState: 'followed',
  reasons: ['followed'],
  parentImported: true,
};
export const scope = { sources: [conversation.source], accountIds: [conversation.accountId] };
export const discussionHandlers: PreviewHandlers = {
  chatDiscussionState: (ref) => ({ parentId: ref.parentId, followed: true }),
  chatFavoriteState: () => false,
  chatConversations: () => ({ items: [conversation], nextCursor: null, total: 1 }),
  chatThreadExcerpts: () => [
    {
      discussion: thread,
      original: message,
      latest: [{ ...message, id: 'preview-reply', parentId: message.nativeId, bodyMd: 'Thanks for the update.' }],
      hidden: 0,
      replies: 1,
      generation: 'preview',
      incomplete: false,
    },
  ],
  chatHistory: () => ({
    conversation,
    messages: [message],
    olderCursor: null,
    newerCursor: null,
    total: 1,
    parentImported: true,
    incompleteContext: false,
  }),
  slackMentionSuggestions: () => [{ userId: 'U123', label: 'Maya Chen', handle: 'maya' }],
  chatRecipients: () => [],
};

/** A Teams channel on the shared Chat reads (unify-teams-shared-surfaces): the source account names it, not the Microsoft key. */
export const teamsChannel: SourceConversation = {
  ...conversation,
  source: 'teams',
  accountId: 'preview-teams',
  nativeConversationId: '19:design@thread.tacv2',
  label: 'Product design',
  kind: 'channel',
};
/** One held Teams message with its Teams detail. */
export function teamsMessage(over: Partial<ChatMessage> & { author?: string; files?: string[] } = {}): ChatMessage {
  const { author = 'Maya Chen', files = [], ...rest } = over;
  const base: ChatMessage = {
    ...message,
    id: 'preview-teams-post',
    nativeId: 'post',
    conversation: teamsChannel,
    unread: false,
    replyCount: null,
    bodyMd: 'How should we organize the interview notes?',
    preview: 'How should we organize the interview notes?',
    ...rest,
  };
  return {
    ...base,
    detail: {
      id: base.id,
      source: 'teams',
      accountId: base.conversation.accountId,
      accountLabel: 'alex@northwind.example',
      timestamp: base.timestamp,
      context: 'work',
      title: null,
      preview: base.preview,
      bodyMd: base.bodyMd,
      bodyFormat: 'text',
      bodyStatus: 'ok',
      enabled: true,
      direction: base.direction,
      conversation: { name: 'Product design', kind: 'channel' },
      parent: base.parentId,
      mentionsSelf: false,
      deepLinkUri: null,
      participants: [
        {
          role: 'sender',
          self: base.direction === 'outgoing',
          name: base.direction === 'outgoing' ? null : author,
          address: base.direction === 'outgoing' ? 'me' : author.toLowerCase().replace(/\s/g, '-'),
          contact: null,
        },
      ],
      reactions: [],
      files: files.map((name, index) => ({ id: `file-${index}`, name })),
      editedAt: null,
      teamsRevision: 1,
      fields: [],
    },
  };
}
