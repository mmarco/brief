import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContentBody } from './ContentBody';

const meta = { title: 'Components/Content/Body', component: ContentBody } satisfies Meta<typeof ContentBody>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Available: Story = {
  args: { status: 'ok', bodyMd: '## Atlas review\n\nMaya proposed a **quieter** Inbox with clearer priority groups.' },
};
export const Partial: Story = { args: { status: 'partial', bodyMd: 'The first part of this message is available.' } };
export const Encrypted: Story = { args: { status: 'encrypted', bodyMd: null } };
export const NotDownloaded: Story = { args: { status: 'not-downloaded', bodyMd: null } };
