import type { Meta, StoryObj } from '@storybook/react-vite';
import { ReaderAttachmentRow } from './ReaderAttachmentRow';

const meta = {
  title: 'Components/Readers/ReaderAttachmentRow',
  component: ReaderAttachmentRow,
  decorators: [
    (Story) => (
      <ul>
        <Story />
      </ul>
    ),
  ],
} satisfies Meta<typeof ReaderAttachmentRow>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Ready: Story = {
  args: {
    attachmentId: 'plan',
    filename: 'Quarterly plan.pdf',
    filenameAction: { onActivate: () => {} },
    size: 430080,
    bytes: 430080,
    mimeType: 'application/pdf',
    state: 'Downloaded',
    actions: [{ key: 'save', label: 'Save a copy', onClick: () => {} }],
  },
};
