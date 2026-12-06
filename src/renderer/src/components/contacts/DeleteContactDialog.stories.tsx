import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { DeleteContactDialog } from './DeleteContactDialog';
import { PEOPLE } from '../../../preview/data/cast';
import { contactDetail } from '../../../preview/data/details';
const meta = { title: 'Components/Contacts/DeleteContactDialog', component: DeleteContactDialog } satisfies Meta<
  typeof DeleteContactDialog
>;
export default meta;
function ControlledDialog(args: ComponentProps<typeof DeleteContactDialog>): JSX.Element {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Delete contact
      </button>
      <DeleteContactDialog {...args} open={open} onOpenChange={setOpen} onDeleted={() => setOpen(false)} />
    </>
  );
}
export const Example: StoryObj<typeof meta> = {
  args: {
    contact: contactDetail(PEOPLE.maya),
    attached: 1,
    open: true,
    onOpenChange: () => {},
    onDeleted: () => {},
    onReviewAgain: () => {},
  },
  render: (args) => <ControlledDialog {...args} />,
};
