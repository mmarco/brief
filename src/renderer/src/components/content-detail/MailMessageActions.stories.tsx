import type { Meta, StoryObj } from '@storybook/react-vite';
import { MailMessageActions, MailComposePlaceholders } from './MailMessageActions';

const meta = { title: 'Components/Readers/MailMessageActions', component: MailMessageActions } satisfies Meta<
  typeof MailMessageActions
>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ComposePlaceholders = { render: () => <MailComposePlaceholders /> };
export const Toolbar: Story = { args: { recordId: 'preview-gmail-roadmap', source: 'gmail', onReply: () => {} } };
