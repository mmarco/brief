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
    onRevoke: () => undefined,
  },
  parameters: { productionOwner: 'src/renderer/src/components/DisconnectDialog.tsx' },
} satisfies Meta<typeof DisconnectDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
/** A source on the browser session: Disconnect ends nothing at the provider and links to its own page. */
export const Disconnect: Story = {};
export const DeleteRetainedData: Story = { args: { mode: 'delete' } };
export const Pending: Story = { args: { pending: true } };
export const BrowserSessionWhatsApp: Story = {
  args: { source: 'whatsapp', label: 'WhatsApp', account: '+1 555 0100' },
};
/** iMessage is not a browser source: it keeps its own copy and has no provider page. */
export const IMessage: Story = { args: { source: 'imessage', label: 'iMessage', account: undefined } };
