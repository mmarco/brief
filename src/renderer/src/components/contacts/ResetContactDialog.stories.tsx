import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ResetContactDialog } from './ResetContactDialog';
import { PEOPLE } from '../../../preview/data/cast';
import { contactDetail } from '../../../preview/data/details';
import { Button } from '../ui/button';
const meta = { title: 'Components/Contacts/ResetContactDialog', component: ResetContactDialog } satisfies Meta<
  typeof ResetContactDialog
>;
export default meta;
function ControlledDialog(args: ComponentProps<typeof ResetContactDialog>): JSX.Element {
  const [open, setOpen] = useState(true);
  return (
    <>
      <Button type="button" onClick={() => setOpen(true)}>
        Reset contact
      </Button>
      <ResetContactDialog {...args} open={open} onOpenChange={setOpen} onReset={() => setOpen(false)} />
    </>
  );
}
export const Example: StoryObj<typeof meta> = {
  args: {
    contact: contactDetail(PEOPLE.maya),
    attached: 1,
    held: true,
    open: true,
    onOpenChange: () => {},
    onReset: () => {},
    onReviewAgain: () => {},
  },
  render: (args) => <ControlledDialog {...args} />,
};
