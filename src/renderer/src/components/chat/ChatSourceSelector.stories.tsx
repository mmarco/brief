import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatSourceSelector } from './ChatSourceSelector';
import { discussionHandlers } from '../../../preview/data/chatExamples';
import type { PreviewHandlers } from '../../../preview/bridge';

const navigation: Awaited<ReturnType<NonNullable<PreviewHandlers['chatNavigation']>>> = {
  mode: 'chat',
  sources: ['slack', 'teams', 'imessage'],
  accountIds: ['preview-slack', 'preview-imessage'],
  hiddenAccountIds: [],
};
const handlers: Partial<PreviewHandlers> = {
  ...discussionHandlers,
  chatNavigation: () => navigation,
  setChatNavigation: (choice) => ({ ...navigation, ...choice }),
};
const meta = {
  title: 'Components/Chat/ChatSourceSelector',
  component: ChatSourceSelector,
  parameters: { briefHandlers: handlers },
} satisfies Meta<typeof ChatSourceSelector>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: {} };
