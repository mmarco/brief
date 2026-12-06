import type { Meta, StoryObj } from '@storybook/react-vite';
import { StarSyncGrantDialog } from './StarSyncGrantDialog';

const meta = {
  title: 'Components/Stars/Sync permission',
  component: StarSyncGrantDialog,
  args: { recordId: 'fictional-message', provider: 'Gmail', onGranted: () => undefined, onClose: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/stars/StarSyncGrantDialog.tsx' },
} satisfies Meta<typeof StarSyncGrantDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Gmail: Story = {};
export const Outlook: Story = { args: { provider: 'Outlook' } };
