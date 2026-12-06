import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatThreadCard } from './ChatThreadCard';
import { discussionHandlers, thread, scope } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatThreadCard',
  component: ChatThreadCard,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatThreadCard>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { thread, scope, onVisible: () => {}, onRetry: () => {} } };
