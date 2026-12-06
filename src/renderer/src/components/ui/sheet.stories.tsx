import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button';
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from './sheet';

const meta = {
  title: 'Shared controls/Sheet',
  component: Sheet,
  parameters: { productionOwner: 'src/renderer/src/components/ui/sheet.tsx' },
} satisfies Meta<typeof Sheet>;
export default meta;
type Story = StoryObj<typeof meta>;
export const LeftPanel: Story = {
  render: () => (
    <Sheet>
      <SheetTrigger asChild>
        <Button>Open navigation</Button>
      </SheetTrigger>
      <SheetContent>
        <SheetTitle>Navigation</SheetTitle>
        <SheetDescription>Choose a section.</SheetDescription>
        <nav>Inbox · People · Settings</nav>
      </SheetContent>
    </Sheet>
  ),
};
export const RightPanel: Story = {
  render: () => (
    <Sheet defaultOpen>
      <SheetContent side="right">
        <SheetTitle>Details</SheetTitle>
        <SheetDescription>Record details appear here.</SheetDescription>
      </SheetContent>
    </Sheet>
  ),
};
