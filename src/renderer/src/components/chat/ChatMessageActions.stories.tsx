import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatMessageActions } from './ChatMessageActions';
import { discussionHandlers } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatMessageActions',
  component: ChatMessageActions,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatMessageActions>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { recordId: 'preview-slack-design', localDelete: { title: 'Design notes' }, copyText: 'Design notes' },
};
