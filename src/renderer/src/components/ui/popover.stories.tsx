import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button';
import { Popover, PopoverContent, PopoverTrigger } from './popover';

const meta = {
  title: 'Shared controls/Popover',
  component: Popover,
  parameters: { productionOwner: 'src/renderer/src/components/ui/popover.tsx' },
} satisfies Meta<typeof Popover>;
export default meta;
type Story = StoryObj<typeof meta>;
export const ActionPanel: Story = {
  render: () => (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="secondary">Choose a source</Button>
      </PopoverTrigger>
      <PopoverContent>
        <p>Search within one source.</p>
        <Button>Gmail</Button>
      </PopoverContent>
    </Popover>
  ),
};
