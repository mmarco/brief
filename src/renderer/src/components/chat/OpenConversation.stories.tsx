import type { Meta, StoryObj } from '@storybook/react-vite';
import { OpenConversation } from './OpenConversation';
import { discussionHandlers } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/OpenConversation',
  component: OpenConversation,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof OpenConversation>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { recordId: 'preview-imessage-sam' } };
