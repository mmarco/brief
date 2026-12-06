import { createRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { TopBar } from './TopBar';

const meta = {
  title: 'Components/Top bar',
  component: TopBar,
  args: {
    navigationOpen: false,
    navigationToggleRef: createRef<HTMLButtonElement>(),
    onOpenNavigation: () => undefined,
    onOpenAssistant: () => undefined,
    onCollapseAssistant: () => undefined,
  },
  parameters: { productionOwner: 'src/renderer/src/components/TopBar.tsx' },
} satisfies Meta<typeof TopBar>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
export const AssistantOpen: Story = { args: { assistantOpen: true } };
export const NavigationOpen: Story = { args: { navigationOpen: true } };
