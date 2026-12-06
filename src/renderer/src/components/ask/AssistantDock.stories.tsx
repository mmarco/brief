import type { Meta, StoryObj } from '@storybook/react-vite';
import { AssistantDock } from './AssistantDock';

const meta = {
  title: 'Components/Ask/Assistant Dock',
  component: AssistantDock,
  parameters: { briefHandlers: { listChats: () => ({ rows: [], nextCursor: null }) } },
} satisfies Meta<typeof AssistantDock>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {
  args: { open: true, onClose: () => {}, draftRequest: null, searchRequest: null, screenSource: 'Inbox' },
};
export const Closed: Story = {
  args: { open: false, onClose: () => {}, draftRequest: null, searchRequest: null, screenSource: 'Inbox' },
};
