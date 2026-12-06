import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';
import { previewRoute } from '../../preview/routes';

const meta = { title: 'Screens/Inbox', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Inbox: Story = { parameters: { briefRoute: '/inbox' } };
export const WindowsFirstLaunch: Story = { parameters: { briefRoute: '/setup', platform: 'win32' } };
export const Starred: Story = { parameters: { briefRoute: '/inbox/starred' } };
export const MailReader: Story = { parameters: { briefRoute: previewRoute('Inbox, an email open') } };
export const ChatReader: Story = { parameters: { briefRoute: previewRoute('Inbox, a chat open') } };
export const Drafts: Story = { parameters: { briefRoute: '/inbox/drafts' } };
export const Sent: Story = { parameters: { briefRoute: '/inbox/sent' } };
