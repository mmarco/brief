import type { Meta, StoryObj } from '@storybook/react-vite';
import { FdaRequestModal } from './FdaRequestModal';

const meta = {
  title: 'Components/Full disk access request',
  component: FdaRequestModal,
  args: {
    triggeringConnector: 'apple-notes',
    appBundlePath: '/Applications/Brief-Dev.app',
    onOpenSettings: () => undefined,
    onRestart: () => undefined,
    onCancel: () => undefined,
  },
  parameters: { productionOwner: 'src/renderer/src/components/FdaRequestModal.tsx', platform: 'darwin' },
} satisfies Meta<typeof FdaRequestModal>;
export default meta;
type Story = StoryObj<typeof meta>;
export const AppleNotes: Story = {};
export const AppleMail: Story = { args: { triggeringConnector: 'apple-mail' } };
