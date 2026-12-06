import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ScopeTabs } from './scope-tabs';

const meta = {
  title: 'Shared controls/Scope tabs',
  parameters: { productionOwner: 'src/renderer/src/components/ui/scope-tabs.tsx' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Sources: Story = {
  render: () => {
    const [selected, setSelected] = useState('all');
    return (
      <ScopeTabs
        label="Sources"
        selected={selected}
        onSelect={setSelected}
        tabs={[
          { id: 'all', label: 'All', count: 23 },
          { id: 'gmail', label: 'Gmail', count: 18 },
          { id: 'notes', label: 'Notes', count: 5 },
        ]}
      />
    );
  },
};
