import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttachmentSourceIcon } from './AttachmentSourceIcon';

const meta = {
  title: 'Components/Knowledge/AttachmentSourceIcon',
  component: AttachmentSourceIcon,
} satisfies Meta<typeof AttachmentSourceIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The tooltip identifies both the source and the account. */
export const GmailAccount: Story = { args: { source: 'gmail', account: 'alex@example.test' } };
export const SourceOnly: Story = { args: { source: 'whatsapp' } };
