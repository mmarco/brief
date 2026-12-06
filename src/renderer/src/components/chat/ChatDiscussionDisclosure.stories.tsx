import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatDiscussionDisclosure } from './ChatDiscussionDisclosure';
import { discussionHandlers, message } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatDiscussionDisclosure',
  component: ChatDiscussionDisclosure,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatDiscussionDisclosure>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { message, renderDiscussion: () => <p>Thanks for the update.</p> },
};
