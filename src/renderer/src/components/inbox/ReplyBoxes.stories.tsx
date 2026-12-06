import type { Meta, StoryObj } from '@storybook/react-vite';
import { RECORDS } from '../../../preview/data/records';
import { mailComposerHandlers } from '../../../preview/featureFixtures';
import type { ReaderThread } from './conversationReaderPort';
import { MailReplyBox } from './MailReplyBox';
import { ReaderReplyBox } from './ReaderReplyBox';
import { ReaderReplyTray } from './ReaderReplyTray';

const mail = RECORDS.find((row) => row.source === 'gmail');
if (!mail || !mail.accountId) throw new Error('The reply stories need a fictional Gmail message.');
const thread: ReaderThread = { accountId: mail.accountId, rows: [mail], inspect: async () => null };

const meta = {
  title: 'Components/Inbox/Reply Boxes',
  parameters: { layout: 'fullscreen', briefHandlers: mailComposerHandlers() },
} satisfies Meta;
export default meta;
type Story = StoryObj;

export const MailReply: Story = {
  render: () => (
    <div style={{ maxWidth: 760, padding: 16 }}>
      <MailReplyBox source="gmail" thread={thread} />
    </div>
  ),
};

export const ReaderMailReply: Story = {
  render: () => (
    <div style={{ maxWidth: 760, padding: 16 }}>
      <ReaderReplyBox source="gmail" live conversation={null} thread={thread} />
    </div>
  ),
};

export const ClosedReplyTray: Story = {
  render: () => (
    <div style={{ maxWidth: 760, padding: 16 }}>
      <ReaderReplyTray
        label="Reply to Maya Chen · Today"
        person
        presentation={{ hasDraft: false, statusText: null, blockingError: null }}
      >
        <textarea aria-label="Reply" placeholder="Write a reply…" />
      </ReaderReplyTray>
    </div>
  ),
};

export const OpenReplyTray: Story = {
  render: () => (
    <div style={{ maxWidth: 760, padding: 16 }}>
      <ReaderReplyTray
        label="Reply to Maya Chen · Today"
        person
        inlineChat
        presentation={{ hasDraft: true, statusText: 'Saved locally', blockingError: null }}
      >
        <textarea aria-label="Reply" defaultValue="Thanks, Maya. I’ll review this today." />
      </ReaderReplyTray>
    </div>
  ),
};
