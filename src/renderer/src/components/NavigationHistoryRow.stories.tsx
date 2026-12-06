import type { Meta, StoryObj } from '@storybook/react-vite';
import { NavigationHistoryRow } from './NavigationHistoryRow';

const meta = {
  title: 'Components/Navigation history',
  component: NavigationHistoryRow,
  parameters: { productionOwner: 'src/renderer/src/components/NavigationHistoryRow.tsx' },
} satisfies Meta<typeof NavigationHistoryRow>;
export default meta;
type Story = StoryObj<typeof meta>;
export const AtStart: Story = {};
