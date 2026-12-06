import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { RelationshipInput } from './RelationshipInput';

const meta = {
  title: 'Components/Contacts/RelationshipInput',
  component: RelationshipInput,
} satisfies Meta<typeof RelationshipInput>;
export default meta;
type Story = StoryObj;

function EditableExample(): JSX.Element {
  const [value, setValue] = useState('Colleague');
  const [saved, setSaved] = useState('Colleague');
  return (
    <div style={{ maxWidth: 420 }}>
      <RelationshipInput
        id="story-relationship"
        label="Relationship to you"
        value={value}
        onChange={setValue}
        onCommit={() => setSaved(value)}
      />
      <p role="status">Saved relationship: {saved || 'None'}</p>
    </div>
  );
}

export const Example: Story = { render: () => <EditableExample /> };
