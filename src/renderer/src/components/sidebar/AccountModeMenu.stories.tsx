import type { Meta, StoryObj } from '@storybook/react-vite';
import { AccountModeMenu } from './AccountModeMenu';

const meta = {
  title: 'Components/Sidebar/Account mode',
  component: AccountModeMenu,
  parameters: { productionOwner: 'src/renderer/src/components/sidebar/AccountModeMenu.tsx' },
} satisfies Meta<typeof AccountModeMenu>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Expanded: Story = {};
export const IconRail: Story = { args: { compact: true } };
