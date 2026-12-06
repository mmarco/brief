import type { Meta, StoryObj } from '@storybook/react-vite';
import { QrCode, WhatsappPairDialog } from './WhatsappPairDialog';

const meta = {
  title: 'Components/WhatsApp/Pair account',
  component: WhatsappPairDialog,
  args: { onCancel: () => undefined, onClose: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/whatsapp/WhatsappPairDialog.tsx' },
} satisfies Meta<typeof WhatsappPairDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const PreparingCode: Story = {};
export const Relink: Story = { args: { relink: '+1 202 555 0100' } };
export const Code: Story = {
  render: () => (
    <QrCode
      label="WhatsApp linking code"
      modules={[
        [true, true, true, false, true],
        [true, false, true, false, false],
        [true, true, true, true, true],
        [false, false, true, false, true],
        [true, false, true, true, true],
      ]}
    />
  ),
};
