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
/** Teams and Slack conversations in one list, in the order main returns them (unify-teams-shared-surfaces task 4.3). */
const teamsChannel = {
  ...conversation,
  source: 'teams' as const,
  accountId: 'preview-teams',
  nativeConversationId: '19:launch@thread.tacv2',
  label: 'Launch',
  kind: 'channel' as const,
};
const teamsMeeting = {
  ...teamsChannel,
  nativeConversationId: '19:meeting_sync@thread.v2',
  label: 'Weekly sync',
  kind: 'group' as const,
  meeting: true as const,
};
export const WithTeams: StoryObj<typeof meta> = {
  args: { onNavigate: () => {} },
  parameters: {
    briefHandlers: {
      ...handlers,
      chatNavigation: () => ({ mode: 'chat', sources: ['slack', 'teams'], accountIds: [], hiddenAccountIds: [] }),
      chatConversations: () => ({ items: [teamsChannel, conversation, teamsMeeting], total: 3, nextCursor: null }),
    },
  },
};
