import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatThreadFeed } from './ChatThreadFeed';
import { discussionHandlers, thread, scope } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatThreadFeed',
  component: ChatThreadFeed,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatThreadFeed>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { threads: [thread], scope } };
