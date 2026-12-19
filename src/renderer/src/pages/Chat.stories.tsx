import { photoHandlers } from '../../preview/data/readerPhoto';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';

const meta = { title: 'Screens/Chat', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Favorites: Story = { parameters: { briefRoute: '/chat/favorites' } };
export const Sources: Story = { parameters: { briefRoute: '/chat/sources' } };
export const Compose: Story = { parameters: { briefRoute: '/chat/new' } };
export const Conversation: Story = {
  parameters: { briefRoute: '/chat/conversation/preview-imessage/chat-sam?source=imessage' },
};

export const ImageAttachment: Story = {
  parameters: {
    briefRoute: '/chat/conversation/preview-imessage/chat-sam?source=imessage',
    briefHandlers: photoHandlers,
  },
};
