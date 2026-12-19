import type { Meta } from '@storybook/react-vite';
import { teamsChannel } from '../../../preview/data/chatExamples';
import { TeamsChatProvider } from './teamsChat';
import { TeamsConversationControls } from './TeamsConversationControls';

const direct = {
  ...teamsChannel,
  nativeConversationId: '19:mina@unq.gbl.spaces',
  label: 'Mina Torres',
  kind: 'direct' as const,
};

export default {
  title: 'Components/Chat/Teams conversation controls',
  component: TeamsConversationControls,
  parameters: {
    briefHandlers: {
      readTeamsView: () => ({
        accounts: [{ key: 'tenant:alex', address: 'alex@northwind.example' }],
        conversations: [{ id: direct.nativeConversationId, kind: 'direct', teamId: null, name: 'Mina Torres' }],
        attention: null,
        participants: {
          complete: false,
          members: [
            { nativeId: 'mina', name: 'Mina Torres', contactId: null, verified: true },
            { nativeId: 'alex', name: 'Alex Kim', contactId: null, verified: true },
          ],
        },
        permissions: { send: true, owned: [], read: false },
        messages: [],
        more: false,
        older: false,
      }),
      teamsAction: () => 'confirmed',
    },
  },
} satisfies Meta;

/** A Teams chat's header controls: Conversation details and the explicit read action. */
export const DirectChat = {
  render: () => (
    <TeamsChatProvider accountKey="tenant:alex" conversation={direct.nativeConversationId} revision={0}>
      <TeamsConversationControls conversation={direct} />
    </TeamsChatProvider>
  ),
};
