import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './dropdown-menu';

const meta = {
  title: 'Shared controls/Dropdown menu',
  component: DropdownMenu,
  parameters: { productionOwner: 'src/renderer/src/components/ui/dropdown-menu.tsx' },
} satisfies Meta<typeof DropdownMenu>;
export default meta;
type Story = StoryObj<typeof meta>;
export const AccountMode: Story = {
  render: () => {
    const [value, setValue] = useState('all');
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary">Account mode</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>Show accounts</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuRadioGroup value={value} onValueChange={setValue}>
            <DropdownMenuRadioItem value="all">All accounts</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="work">Work</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="personal">Personal</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => undefined}>Manage accounts</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  },
};
