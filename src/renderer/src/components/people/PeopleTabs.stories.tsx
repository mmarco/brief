import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { PeopleTab } from '../../pages/peopleLocation';
import { PeopleTabs } from './PeopleTabs';

const meta = {
  title: 'Components/People/PeopleTabs',
  component: PeopleTabs,
} satisfies Meta<typeof PeopleTabs>;
export default meta;
type Story = StoryObj;

function SelectableExample(): JSX.Element {
  const [tab, setTab] = useState<PeopleTab>('review');
  const [newContact, setNewContact] = useState(false);
  return (
    <>
      <PeopleTabs
        tab={tab}
        review={{ newSenders: 1, samePerson: 0, suggestedGroups: 0, total: 1, incomplete: false }}
        listTotals={{ people: 5, services: 1 }}
        onSelect={setTab}
        onNewContact={() => setNewContact(true)}
      />
      <p role="status" style={{ padding: 16 }}>
        {newContact
          ? 'New contact selected'
          : `Showing ${tab === 'attention' ? 'Priority rules' : tab === 'all' ? 'All contacts' : 'Review'}`}
      </p>
    </>
  );
}

export const Example: Story = { render: () => <SelectableExample /> };
