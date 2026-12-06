import type { Meta, StoryObj } from '@storybook/react-vite';
import { Icon } from './Icon';

const meta = {
  title: 'Shared controls/Icon',
  component: Icon,
  args: { name: 'search' },
  parameters: { productionOwner: 'src/renderer/src/components/ui/Icon.tsx' },
} satisfies Meta<typeof Icon>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Decorative: Story = {};
export const Named: Story = { args: { name: 'warning', label: 'Warning', filled: true, size: 32 } };
