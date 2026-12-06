import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatStateProvider } from '../../lib/chatState';
import { chatComposerHandlers, storyChatTarget } from '../../../preview/featureFixtures';
import { ConversationComposer } from './ConversationComposer';

const meta = {
  title: 'Components/Chat/Conversation Composer',
  component: ConversationComposer,
  decorators: [
    (Story) => (
      <ChatStateProvider>
        <div style={{ maxWidth: 680, padding: 16 }}>
          <Story />
        </div>
      </ChatStateProvider>
    ),
  ],
  parameters: { briefHandlers: chatComposerHandlers },
} satisfies Meta<typeof ConversationComposer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const LocalDraft: Story = {
  args: {
    conversation: {
      source: storyChatTarget.source,
      accountId: storyChatTarget.accountId,
      nativeConversationId: storyChatTarget.nativeConversationId!,
    },
    parent: null,
    replyQuote: null,
    imessageService: null,
    offerSend: false,
  },
};
