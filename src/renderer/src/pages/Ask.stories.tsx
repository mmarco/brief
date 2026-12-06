import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';

const meta = { title: 'Screens/Ask', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NewConversation: Story = { parameters: { briefRoute: '/ask' } };
export const SavedSource: Story = { parameters: { briefRoute: '/ask/preview-chat/sources/preview-source' } };
export const CitedSource: Story = { parameters: { briefRoute: '/cited/preview-chat?thread=preview-source' } };
export const SavedConversation: Story = { parameters: { briefRoute: '/ask/preview-chat' } };
