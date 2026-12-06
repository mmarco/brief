import type { Meta, StoryObj } from '@storybook/react-vite';
import { SlackPreview } from './SlackComposeTools';
import { discussionHandlers } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/SlackPreview',
  component: SlackPreview,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof SlackPreview>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { body: 'The design notes are ready.', composition: null } };
