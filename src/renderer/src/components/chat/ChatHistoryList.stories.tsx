import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatHistoryList } from './ChatHistoryList';
import { discussionHandlers, conversation } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatHistoryList',
  component: ChatHistoryList,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatHistoryList>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { request: { conversation } } };
