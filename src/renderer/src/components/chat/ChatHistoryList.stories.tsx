import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatHistoryList } from './ChatHistoryList';
import { discussionHandlers, conversation, message } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatHistoryList',
  component: ChatHistoryList,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatHistoryList>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { request: { conversation } } };

export const RecentConversation: StoryObj<typeof meta> = {
  args: { request: { conversation } },
  decorators: [
    (Story) => (
      <div style={{ display: 'flex', flexDirection: 'column', height: 320 }}>
        <Story />
      </div>
    ),
  ],
  parameters: {
    briefHandlers: {
      ...discussionHandlers,
      chatHistory: () => ({
        conversation,
        messages: [
          {
            ...message,
            id: 'preview-sent',
            nativeId: 'sent',
            order: '0',
            direction: 'outgoing',
            timestamp: message.timestamp - 60_000,
            preview: 'Are the design notes ready?',
            bodyMd: 'Are the design notes ready?',
            unread: false,
            replyCount: null,
          },
          { ...message, replyCount: null },
        ],
        olderCursor: null,
        newerCursor: null,
        total: 2,
        parentImported: true,
        incompleteContext: false,
      }),
    } satisfies typeof discussionHandlers,
  },
};
