import type { Meta, StoryObj } from '@storybook/react-vite';
import { DisconnectDialog } from './DisconnectDialog';

const meta = {
  title: 'Components/Disconnect dialog',
  component: DisconnectDialog,
  args: {
    source: 'gmail',
    label: 'Gmail',
    account: 'alex@example.test',
    mode: 'disconnect',
    pending: false,
    onConfirm: () => undefined,
    onCancel: () => undefined,
  },
  parameters: { productionOwner: 'src/renderer/src/components/DisconnectDialog.tsx' },
} satisfies Meta<typeof DisconnectDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Disconnect: Story = {};
export const DeleteRetainedData: Story = { args: { mode: 'delete' } };
export const Pending: Story = { args: { pending: true } };
