import type { Meta, StoryObj } from '@storybook/react-vite';
import { InboxNav } from './InboxNav';
import { InboxChoiceProvider } from '../../lib/inboxChoice';

const meta = {
  title: 'Components/Sidebar/Inbox navigation',
  component: InboxNav,
  decorators: [
    (Story) => (
      <InboxChoiceProvider>
        <Story />
      </InboxChoiceProvider>
    ),
  ],
  args: { onNavigate: () => undefined },
  parameters: { productionOwner: 'src/renderer/src/components/sidebar/InboxNav.tsx', briefRoute: '/inbox' },
} satisfies Meta<typeof InboxNav>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Expanded: Story = {};
export const IconRail: Story = { args: { collapsed: true } };
