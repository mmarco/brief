import type { Meta, StoryObj } from '@storybook/react-vite';
import { SlackSignInDialog } from './SlackSignInDialog';

const meta = {
  title: 'Components/Slack/Sign in',
  component: SlackSignInDialog,
  args: {
    workspace: 'Fictional Studio',
    user: 'Alex Rivera',
    platform: 'darwin',
    onStart: () => undefined,
    onCancel: () => undefined,
    onClose: () => undefined,
    onDone: () => undefined,
  },
  parameters: {
    productionOwner: 'src/renderer/src/components/slack/SlackSignInDialog.tsx',
    platform: 'darwin',
    briefHandlers: { getSlackDevSession: () => ({ available: false }) },
  },
} satisfies Meta<typeof SlackSignInDialog>;
export default meta;
type Story = StoryObj<typeof meta>;
export const MacBrowserOption: Story = {};
export const WindowsSignIn: Story = { args: { platform: 'win32' }, parameters: { platform: 'win32' } };
