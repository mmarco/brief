import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { SEARCH_GROUP_IDS, type SearchGroupId } from '../../../shared/web/searchGroups';
import { SearchSourceTabs } from './SearchSourceTabs';

function Example(): JSX.Element {
  const [selected, setSelected] = useState<SearchGroupId>('all');
  return (
    <SearchSourceTabs
      groups={SEARCH_GROUP_IDS}
      selected={selected}
      counts={null}
      driveExtra={0}
      onSelect={setSelected}
    />
  );
}

const meta = { title: 'Components/Search/Source Tabs', component: SearchSourceTabs } satisfies Meta<
  typeof SearchSourceTabs
>;
export default meta;
type Story = StoryObj;

export const SelectSource: Story = { render: () => <Example /> };
