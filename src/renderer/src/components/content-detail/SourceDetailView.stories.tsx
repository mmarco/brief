import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceDetailView } from './SourceDetailView';
import { AttachmentActionProvider } from './AttachmentActions';
import { readerExamples } from '../../../preview/data/readerExamples';
const meta = {
  title: 'Components/Readers/SourceDetailView',
  component: SourceDetailView,
  decorators: [
    (Story) => (
      <AttachmentActionProvider>
        <Story />
      </AttachmentActionProvider>
    ),
  ],
} satisfies Meta<typeof SourceDetailView>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Mail: Story = { args: { detail: readerExamples.gmail, onAttachment: () => {}, onOpenExternal: () => {} } };
