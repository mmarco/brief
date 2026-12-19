import type { Meta } from '@storybook/react-vite';
import { discussionHandlers, teamsChannel, teamsMessage } from '../../../preview/data/chatExamples';
import { TeamsCitedThread } from './TeamsCitedThread';

export default {
  title: 'Components/Ask/Teams cited thread',
  component: TeamsCitedThread,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta;

const root = teamsMessage();
const reply = teamsMessage({
  id: 'preview-teams-reply',
  nativeId: 'reply',
  parentId: 'post',
  direction: 'outgoing',
  bodyMd: 'Let’s group them by task.',
  preview: 'Let’s group them by task.',
  timestamp: root.timestamp + 60_000,
});

/** A cited channel reply in the Ask thread pane: its held thread, the cited mark and the link to the discussion. */
export const CitedReply = {
  render: () => (
    <TeamsCitedThread
      target={{
        messages: [],
        conversationRef: {
          source: 'teams',
          accountId: teamsChannel.accountId,
          nativeConversationId: teamsChannel.nativeConversationId,
        },
        history: [root, reply],
        recordId: reply.id,
        name: 'Product design',
        account: 'tenant:alex',
        conversation: teamsChannel.nativeConversationId,
        message: 'reply',
        parent: 'post',
        revision: 1,
      }}
    />
  ),
};
