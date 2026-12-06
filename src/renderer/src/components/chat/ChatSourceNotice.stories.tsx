import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatSourceNotice } from './ChatSourceNotice';
import { discussionHandlers } from '../../../preview/data/chatExamples';
import { SUMMARIES } from '../../../preview/data/sources';
const meta = {
  title: 'Components/Chat/ChatSourceNotice',
  component: ChatSourceNotice,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatSourceNotice>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { source: 'slack', summary: SUMMARIES.find((item) => item.source === 'slack')! },
};
