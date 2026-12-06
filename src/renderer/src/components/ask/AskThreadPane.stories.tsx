import type { Meta, StoryObj } from '@storybook/react-vite';
import { AskThreadPane } from './AskThreadPane';

const selection = {
  chatId: 'storybook-ask',
  itemId: 'storybook-source',
  headMessageId: 'storybook-answer',
  recordId: 'storybook-record',
};
const meta = {
  title: 'Components/Ask/Thread Pane',
  component: AskThreadPane,
  parameters: { layout: 'fullscreen' },
} satisfies Meta<typeof AskThreadPane>;
export default meta;
type Story = StoryObj<typeof meta>;

export const DeletedCitation: Story = {
  args: { selection, onSelect: () => {}, onClose: () => {} },
  parameters: { briefHandlers: { resolveAskThreadTarget: () => ({ kind: 'unavailable', reason: 'record-purged' }) } },
};
export const SavedCopyOnly: Story = {
  args: { selection, onSelect: () => {}, onClose: () => {} },
  parameters: { briefHandlers: { resolveAskThreadTarget: () => ({ kind: 'copy' }) } },
};
