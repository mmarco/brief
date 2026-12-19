import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';
import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import { countsByGroup } from '../../../shared/web/searchGroups';

const meta = { title: 'Screens/Search', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Search: Story = { parameters: { briefRoute: '/search' } };

export const TeamsMessages: Story = {
  parameters: {
    briefRoute: '/search?q=launch&in=messages',
    briefHandlers: {
      readTeamsView: () => ({
        hasMessages: true,
        accounts: [],
        conversations: [],
        messages: [],
        more: false,
        older: false,
      }),
      searchCounts: () => ({ ...countsByGroup({ teams: 1 }), indexing: false }),
      search: () => ({
        contacts: [],
        contentStatus: 'ok',
        // A Teams message is an ordinary record of the shared index: one row, opened in its conversation.
        sourceHits: [
          {
            recordId: 'teams-record-2',
            accountId: 'teams-north',
            source: 'teams',
            kind: 'content',
            revision: 1,
            title: null,
            timestamp: 1797084000000,
            context: 'work',
            bodyStatus: 'ok',
            allDay: false,
            snippet: 'Can we move the launch to Thursday?',
            score: 1,
            matchedBy: 'lexical',
            version: null,
            sourceStatus: CURRENT_SOURCE_STATUS,
            place: { sender: null, where: { kind: 'label', label: 'Launch' }, people: null },
            chatTarget: { nativeConversationId: 'launch', parentId: null },
          },
        ],
      }),
    },
  },
};
