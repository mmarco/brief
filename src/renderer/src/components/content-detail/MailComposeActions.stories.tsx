import type { Meta, StoryObj } from '@storybook/react-vite';
import { MailComposeActions } from './MailComposeActions';

const meta = { title: 'Components/Readers/MailComposeActions', component: MailComposeActions } satisfies Meta<
  typeof MailComposeActions
>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ReplyAndForward: Story = {
  args: {
    source: 'gmail',
    recordId: 'preview-gmail-roadmap',
    account: { accountId: 'preview-gmail', address: 'alex@example.test' },
  },
};
