import type { Meta, StoryObj } from '@storybook/react-vite';
import { MessageStar } from './MessageStar';

const meta = {
  title: 'Components/Stars/Message star',
  component: MessageStar,
  args: { recordId: 'fictional-message', source: 'gmail' },
  parameters: { productionOwner: 'src/renderer/src/components/stars/MessageStar.tsx' },
} satisfies Meta<typeof MessageStar>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Gmail: Story = {};
export const LocalOnly: Story = { args: { source: 'imessage' } };
export const Unavailable: Story = { args: { unavailable: true } };
