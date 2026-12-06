import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from './dialog';

const meta = {
  title: 'Shared controls/Dialog',
  component: Dialog,
  parameters: { productionOwner: 'src/renderer/src/components/ui/dialog.tsx' },
} satisfies Meta<typeof Dialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Confirmation: Story = {
  render: () => (
    <Dialog>
      <DialogTrigger asChild>
        <Button>Open dialog</Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Remove this connection?</DialogTitle>
        <DialogDescription>You can connect this source again later.</DialogDescription>
        <div style={{ display: 'flex', gap: 8, marginTop: 24 }}>
          <DialogClose asChild>
            <Button variant="secondary">Cancel</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button>Remove</Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  ),
};
export const Open: Story = {
  render: () => (
    <Dialog defaultOpen>
      <DialogContent>
        <DialogTitle>Review changes</DialogTitle>
        <DialogDescription>Check the details before you continue.</DialogDescription>
        <DialogClose asChild>
          <Button>Done</Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  ),
};
