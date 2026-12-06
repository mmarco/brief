import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from '../ui/button';
import { RailTip } from './RailTip';

const meta = {
  title: 'Components/Sidebar/Rail tip',
  component: RailTip,
  parameters: { productionOwner: 'src/renderer/src/components/sidebar/RailTip.tsx' },
} satisfies Meta<typeof RailTip>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Collapsed: Story = { args: { label: 'Inbox', show: true, children: <Button>Open Inbox</Button> } };
export const Expanded: Story = { args: { label: 'Inbox', show: false, children: <Button>Open Inbox</Button> } };
