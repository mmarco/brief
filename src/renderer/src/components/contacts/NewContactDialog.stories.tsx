import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { NewContactDialog } from './NewContactDialog';

const meta = { title: 'Components/Contacts/NewContactDialog', component: NewContactDialog } satisfies Meta<
  typeof NewContactDialog
>;
export default meta;
function ControlledDialog(args: ComponentProps<typeof NewContactDialog>): JSX.Element {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        New contact
      </button>
      <NewContactDialog {...args} open={open} onOpenChange={setOpen} onCreated={() => setOpen(false)} />
    </>
  );
}
export const Example: StoryObj<typeof meta> = {
  args: { open: true, groups: null, onOpenChange: () => {}, onCreated: () => {} },
  render: (args) => <ControlledDialog {...args} />,
};
