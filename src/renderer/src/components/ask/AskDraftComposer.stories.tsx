import type { Meta, StoryObj } from '@storybook/react-vite';
import { AskDraftComposer } from './AskDraftComposer';

const meta = {
  title: 'Components/Ask/Draft Composer',
  component: AskDraftComposer,
} satisfies Meta<typeof AskDraftComposer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Suggestions: Story = {
  args: { suggestions: ['What changed in the Atlas plan?', 'What did Maya say about the review?'] },
};
export const Blank: Story = { args: { suggestions: [] } };
