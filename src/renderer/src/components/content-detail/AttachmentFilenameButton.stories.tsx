import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttachmentFilenameButton } from './AttachmentFilenameButton';

const meta = {
  title: 'Components/Readers/AttachmentFilenameButton',
  component: AttachmentFilenameButton,
} satisfies Meta<typeof AttachmentFilenameButton>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Available: Story = { args: { filename: 'Quarterly plan.pdf', size: 430080, onActivate: () => {} } };
export const Unavailable: Story = {
  args: { ...Available.args, disabled: true, unavailableReason: 'File unavailable', onActivate: undefined },
};
