import type { Meta, StoryObj } from '@storybook/react-vite';
import { INBOX_ROWS, RECORDS } from '../../../preview/data/records';
import type { ConversationReaderPort } from './conversationReaderPort';
import { InboxEmailThreadReader } from './InboxEmailThreadReader';

const mail = RECORDS.find((row) => row.source === 'gmail');
const conversation = INBOX_ROWS.find((row) => row.conversation.source === 'gmail');
if (!mail || !conversation) throw new Error('The email reader story needs a fictional Gmail conversation.');

const port: ConversationReaderPort = {
  readEmail: async () => ({ rows: [mail], total: 1, olderCursor: null, newerCursor: null }),
  readChat: async () => {
    throw new Error('This story reads email only.');
  },
  inspect: async () => null,
};

const meta = {
  title: 'Components/Inbox/Email Thread Reader',
  component: InboxEmailThreadReader,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof InboxEmailThreadReader>;
export default meta;
type Story = StoryObj;

export const HeldConversation: Story = {
  render: () => (
    <div style={{ minHeight: 600, maxWidth: 860 }}>
      <InboxEmailThreadReader
        selection={{ recordId: mail.id, conversation: conversation.conversation }}
        port={port}
        onRecord={() => {}}
        onDisplayed={() => {}}
        onReadChoice={() => {}}
      />
    </div>
  ),
};
