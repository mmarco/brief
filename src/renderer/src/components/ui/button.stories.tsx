import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button, IconButton, InlineAction } from './button';
import { Icon } from './Icon';

const meta = {
  title: 'Shared controls/Buttons',
  component: Button,
  parameters: { productionOwner: 'src/renderer/src/components/ui/button.tsx' },
} satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Variants: Story = {
  render: () => (
    <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
      <Button onClick={() => undefined}>Save changes</Button>
      <Button variant="secondary">Cancel</Button>
      <Button variant="ghost">More options</Button>
      <Button size="compact">Compact action</Button>
      <IconButton label="Add item">
        <Icon name="add" />
      </IconButton>
      <InlineAction onClick={() => undefined}>Inline action</InlineAction>
    </div>
  ),
};
export const Unavailable: Story = { args: { children: 'Send message', unavailableReason: 'Choose an account first.' } };
export const Disabled: Story = { args: { children: 'Save changes', disabled: true } };
