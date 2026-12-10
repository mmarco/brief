import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { BoardCard } from './attentionBoard';
import { AddPerson, DeleteGroupDialog, GroupMembers, RenameGroup } from './groupParts';
import { Button } from '../ui/button';

const meta = { title: 'Components/People/RenameGroup', component: RenameGroup } satisfies Meta<typeof RenameGroup>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { name: 'Design team', onSave: () => {}, onCancel: () => {} } };

const card: BoardCard = {
  key: 'preview-group-team',
  kind: 'local',
  name: 'Design team',
  count: 3,
  level: 'always',
  can: { addMember: true, removeMember: true, rename: true, remove: true },
  row: { id: 'preview-group-team', name: 'Design team', level: 'always', count: 3, exceptions: 0, origin: 'local' },
};
export const Members: StoryObj = {
  render: () => (
    <GroupMembers
      card={card}
      detail
      run={async (work) => {
        await work();
        return true;
      }}
    />
  ),
};

function AddPersonExample(): JSX.Element {
  const [picked, setPicked] = useState<string | null>(null);
  return (
    <>
      <AddPerson
        placeholder="Find a person"
        label="Add to Design team"
        onPick={async (person) => {
          setPicked(person.displayName);
          return true;
        }}
      />
      {picked && <p role="status">Added {picked} to Design team.</p>}
    </>
  );
}
export const FindPerson: StoryObj = { render: () => <AddPersonExample /> };

function DeleteExample(): JSX.Element {
  const [open, setOpen] = useState(true);
  const [deleted, setDeleted] = useState(false);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        Delete Design team
      </Button>
      <DeleteGroupDialog
        name="Design team"
        count={3}
        open={open}
        onOpenChange={setOpen}
        onDelete={() => setDeleted(true)}
      />
      {deleted && <p role="status">Design team deleted.</p>}
    </>
  );
}
export const DeleteGroup: StoryObj = { render: () => <DeleteExample /> };
