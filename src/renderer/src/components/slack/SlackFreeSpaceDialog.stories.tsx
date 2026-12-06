import type { Meta, StoryObj } from '@storybook/react-vite';
import { SlackFreeSpaceDialog } from './SlackFreeSpaceDialog';

const meta = {
  title: 'Components/Slack/Free up space',
  component: SlackFreeSpaceDialog,
  args: {
    workspace: 'Fictional Studio',
    reclaim: { files: 12, bytes: 157_286_400 },
    pending: false,
    onConfirm: () => undefined,
    onCancel: () => undefined,
  },
  parameters: { productionOwner: 'src/renderer/src/components/slack/SlackFreeSpaceDialog.tsx' },
} satisfies Meta<typeof SlackFreeSpaceDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Confirmation: Story = {};
export const Pending: Story = { args: { pending: true } };
