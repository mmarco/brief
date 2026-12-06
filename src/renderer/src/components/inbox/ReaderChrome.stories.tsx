import type { Meta, StoryObj } from '@storybook/react-vite';
import { INBOX_ROWS, RECORDS } from '../../../preview/data/records';
import { mailComposerHandlers } from '../../../preview/featureFixtures';
import type { ConversationReaderPort, ReaderHeading } from './conversationReaderPort';
import { ConversationReaderFrame } from './ConversationReaderFrame';
import { ReaderMailEnvelope } from './ReaderMailEnvelope';
import { SourceReader } from './SourceReader';

const row = INBOX_ROWS.find((item) => item.conversation.source === 'gmail');
const mail = RECORDS.find((item) => item.source === 'gmail');
if (!row || !mail) throw new Error('The reader chrome stories need fictional mail.');
const heading: ReaderHeading = {
  recordId: mail.id,
  title: mail.title ?? 'Atlas review',
  source: 'gmail',
  accountLabel: 'alex@northwind.example',
  timestamp: mail.timestamp,
  mail: {
    accountAddress: 'alex@northwind.example',
    participants: [
      { role: 'sender', name: 'Maya Chen', address: 'maya@northwind.example', contact: null },
      { role: 'to', name: 'Alex Rivera', address: 'alex@northwind.example', contact: null },
    ],
  },
};
const port: ConversationReaderPort = {
  readEmail: async () => ({ rows: [mail], total: 1, olderCursor: null, newerCursor: null }),
  readChat: async () => {
    throw new Error('This story reads email only.');
  },
  inspect: async () => null,
};
const meta = {
  title: 'Components/Inbox/Reader Chrome',
  parameters: { layout: 'fullscreen', briefHandlers: mailComposerHandlers() },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const Frame: Story = {
  render: () => (
    <div style={{ minHeight: 600, maxWidth: 900 }}>
      <ConversationReaderFrame
        heading={heading}
        source="gmail"
        accountLabel={heading.accountLabel ?? undefined}
        timestamp={heading.timestamp}
        onClose={() => {}}
      >
        <p style={{ padding: 20 }}>The Atlas review notes are ready for Thursday.</p>
      </ConversationReaderFrame>
    </div>
  ),
};

export const SenderAndRecipients: Story = {
  render: () => <ReaderMailEnvelope mail={heading.mail!} timestamp={heading.timestamp} />,
};

export const DispatchedEmail: Story = {
  render: () => (
    <div style={{ minHeight: 600, maxWidth: 900 }}>
      <SourceReader
        selection={{ recordId: mail.id, conversation: row.conversation }}
        port={port}
        onRecord={() => {}}
        onDisplayed={() => {}}
        onReadChoice={() => {}}
      />
    </div>
  ),
};
