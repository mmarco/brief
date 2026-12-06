import type { Meta, StoryObj } from '@storybook/react-vite';
import { INBOX_ROWS } from '../../../preview/data/records';
import { chatComposerHandlers, mailComposerHandlers } from '../../../preview/featureFixtures';
import { InboxConversationReader } from './InboxConversationReader';

const mail = INBOX_ROWS.find((row) => row.conversation.source === 'gmail');
const chat = INBOX_ROWS.find((row) => row.conversation.source === 'slack');
if (!mail || !chat) throw new Error('The Inbox reader stories need fictional mail and chat conversations.');

const meta = {
  title: 'Components/Inbox/Conversation Reader',
  component: InboxConversationReader,
  parameters: {
    layout: 'fullscreen',
    briefHandlers: {
      ...chatComposerHandlers,
      ...mailComposerHandlers(),
      chatDraftForConversation: () => null,
      slackSendAttempts: () => ({ items: [], nextCursor: null }),
    },
  },
} satisfies Meta<typeof InboxConversationReader>;
export default meta;
type Story = StoryObj;

const callbacks = {
  onSelect: () => {},
  onTarget: () => {},
  onRecord: () => {},
  onDisplayed: () => {},
  onReadChoice: () => {},
};
export const Email: Story = {
  render: () => (
    <div style={{ minHeight: 640, maxWidth: 900 }}>
      <InboxConversationReader
        request={{ scope: { view: 'all' }, recordId: mail.targetId, conversation: mail.conversation }}
        {...callbacks}
      />
    </div>
  ),
};
export const Chat: Story = {
  render: () => (
    <div style={{ minHeight: 640, maxWidth: 900 }}>
      <InboxConversationReader
        request={{ scope: { view: 'all' }, recordId: chat.targetId, conversation: chat.conversation }}
        {...callbacks}
      />
    </div>
  ),
};
