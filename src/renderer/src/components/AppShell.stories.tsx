import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppShell } from './AppShell';

const meta = {
  title: 'Components/App shell',
  component: AppShell,
  parameters: { productionOwner: 'src/renderer/src/components/AppShell.tsx' },
} satisfies Meta<typeof AppShell>;
export default meta;
type Story = StoryObj<typeof meta>;
export const InboxFrame: Story = {
  args: {
    children: (
      <main style={{ padding: 24 }}>
        <h1>Inbox</h1>
        <p>The shell surrounds each routed screen. Open the screen stories for populated views.</p>
      </main>
    ),
  },
};
