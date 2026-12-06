import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatRail, ConversationRailRow, NewMessageLink } from './ChatRail';
import { conversation, discussionHandlers } from '../../../preview/data/chatExamples';
import type { PreviewHandlers } from '../../../preview/bridge';

const handlers: Partial<PreviewHandlers> = {
  ...discussionHandlers,
  chatNavigation: () => ({ mode: 'chat', sources: ['slack'], accountIds: ['preview-slack'], hiddenAccountIds: [] }),
};
const meta = {
  title: 'Components/Chat/ChatRail',
  component: ChatRail,
  parameters: { briefHandlers: handlers },
} satisfies Meta<typeof ChatRail>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { onNavigate: () => {} } };
export const MutedConversation = {
  render: () => (
    <ConversationRailRow conversation={{ ...conversation, mute: { state: 'permanent' } }} onNavigate={() => {}} />
  ),
};
export const CompactComposeLink = { render: () => <NewMessageLink collapsed onNavigate={() => {}} /> };
