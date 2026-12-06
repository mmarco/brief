import type { Meta, StoryObj } from '@storybook/react-vite';
import { SearchBar } from './SearchBar';

const meta = {
  title: 'Components/Search bar',
  component: SearchBar,
  parameters: { productionOwner: 'src/renderer/src/components/SearchBar.tsx' },
} satisfies Meta<typeof SearchBar>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
