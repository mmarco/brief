import { photoHandlers } from '../../preview/data/readerPhoto';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';
import { previewRoute } from '../../preview/routes';

import type { PreviewHandlers } from '../../preview/bridge';

const matchingHandlers: PreviewHandlers = {
  getPriorityMatchingStatus: () => ({ state: 'matching', done: 3, total: 12 }),
};

const meta = { title: 'Screens/Inbox', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Inbox: Story = { parameters: { briefRoute: '/inbox' } };
export const MatchingPriorities: Story = {
  parameters: { briefRoute: '/inbox', briefHandlers: matchingHandlers },
};
export const RankingPriorities: Story = {
  parameters: {
    briefRoute: '/inbox',
    briefHandlers: {
      getPriorityMatchingStatus: () => ({ state: 'ranking', done: 1, total: 3 }),
    },
  },
};
export const UnreadFilters: Story = { parameters: { briefRoute: '/inbox/unread?mode=prioritized' } };
export const FiltersCleared: Story = { parameters: { briefRoute: '/inbox?mode=prioritized' } };
export const WindowsFirstLaunch: Story = { parameters: { briefRoute: '/setup', platform: 'win32' } };
export const Starred: Story = { parameters: { briefRoute: '/inbox/starred' } };
export const MailReader: Story = { parameters: { briefRoute: previewRoute('Inbox, an email open') } };
export const ChatReader: Story = { parameters: { briefRoute: previewRoute('Inbox, a chat open') } };
export const Drafts: Story = { parameters: { briefRoute: '/inbox/drafts' } };
export const Sent: Story = { parameters: { briefRoute: '/inbox/sent' } };

export const ImageAttachment: Story = {
  parameters: { briefRoute: previewRoute('Inbox, a chat open'), briefHandlers: photoHandlers },
};
