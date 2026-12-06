import type { Meta, StoryObj } from '@storybook/react-vite';
import { MailAttachmentChips } from './MailAttachmentChips';

const meta = { title: 'Components/Readers/MailAttachmentChips', component: MailAttachmentChips } satisfies Meta<
  typeof MailAttachmentChips
>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Downloaded: Story = {
  args: {
    chips: [
      {
        id: 'plan',
        filename: 'Quarterly plan.pdf',
        size: 430080,
        ready: true,
        open: { onActivate: () => {}, disabled: false, unavailableReason: '' },
        menu: [{ key: 'save', label: 'Save a copy', onClick: () => {} }],
        recovery: null,
        explanation: null,
        progress: null,
      },
    ],
  },
};
