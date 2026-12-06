import type { Meta, StoryObj } from '@storybook/react-vite';
import { INBOX_ROWS } from '../../../preview/data/records';
import { chatComposerHandlers } from '../../../preview/featureFixtures';
import type { ChatMessage, SourceConversation } from '../../../../shared/web/chat';
import type { ConversationReaderPort } from './conversationReaderPort';
import { InboxChatReader } from './InboxChatReader';

const row = INBOX_ROWS.find((item) => item.conversation.source === 'slack');
if (!row) throw new Error('The chat reader story needs a fictional Slack conversation.');
const sourceRef = {
  source: 'slack' as const,
  accountId: row.conversation.accountId,
  nativeConversationId: row.conversation.identity.id,
};
const conversation: SourceConversation = {
  ...sourceRef,
  label: '#atlas-review',
  kind: 'channel',
  newest: row.representative.timestamp,
  count: 1,
  unread: row.unreadCount,
  archived: false,
  selected: true,
  unavailable: false,
  enabled: true,
  coverage: null,
};
const message: ChatMessage = {
  id: row.representative.id,
  nativeId: row.representative.id,
  conversation: sourceRef,
  timestamp: row.representative.timestamp ?? Date.now(),
  order: '000001',
  direction: 'incoming',
  context: 'work',
  preview: row.representative.preview,
  bodyMd: row.representative.preview,
  abbreviated: false,
  deleted: false,
  unread: row.targetUnread,
  who: row.representative.who ?? null,
  parentId: null,
  replyCount: null,
  detail: null,
};
const port: ConversationReaderPort = {
  readEmail: async () => {
    throw new Error('This story reads chat only.');
  },
  readChat: async () => ({
    history: {
      conversation,
      messages: [message],
      olderCursor: null,
      newerCursor: null,
      total: 1,
      parentImported: true,
      incompleteContext: false,
    },
    discussion: null,
    anchorId: message.id,
    replies: {},
  }),
  inspect: async () => null,
};

const meta = {
  title: 'Components/Inbox/Chat Reader',
  component: InboxChatReader,
  parameters: {
    layout: 'fullscreen',
    briefHandlers: {
      ...chatComposerHandlers,
      chatDraftForConversation: () => null,
      slackSendAttempts: () => ({ items: [], nextCursor: null }),
    },
  },
} satisfies Meta<typeof InboxChatReader>;
export default meta;
type Story = StoryObj;

export const HeldConversation: Story = {
  render: () => (
    <div style={{ minHeight: 600, maxWidth: 860 }}>
      <InboxChatReader
        selection={{ recordId: message.id, conversation: row.conversation }}
        port={port}
        onRecord={() => {}}
        onDisplayed={() => {}}
        onReadChoice={() => {}}
      />
    </div>
  ),
};
