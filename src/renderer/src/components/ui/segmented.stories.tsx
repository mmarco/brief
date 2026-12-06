import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Segmented } from './segmented';

const meta = {
  title: 'Shared controls/Segmented',
  parameters: { productionOwner: 'src/renderer/src/components/ui/segmented.tsx' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const SearchMode: Story = {
  render: () => {
    const [value, setValue] = useState('search');
    return (
      <Segmented
        label="Search mode"
        value={value}
        onChange={setValue}
        options={[
          { value: 'search', label: 'Search' },
          { value: 'ask', label: 'Ask' },
        ]}
      />
    );
  },
};
export const WithDisabledChoice: Story = {
  render: () => (
    <Segmented
      label="View"
      value="all"
      onChange={() => undefined}
      options={[
        { value: 'all', label: 'All' },
        { value: 'work', label: 'Work' },
        { value: 'personal', label: 'Personal', disabled: true },
      ]}
    />
  ),
};
