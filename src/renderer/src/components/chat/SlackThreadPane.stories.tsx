import type { Meta, StoryObj } from '@storybook/react-vite';
import { SlackThreadPane } from './SlackThreadPane';
import { discussionHandlers, conversation, message } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/SlackThreadPane',
  component: SlackThreadPane,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof SlackThreadPane>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { conversation, parentId: message.nativeId, onClose: () => {} } };
