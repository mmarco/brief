import type { Meta, StoryObj } from '@storybook/react-vite';
import { SearchResultsPanel, SearchStatus } from './SearchResultsPanel';

const results = {
  contacts: [
    { id: 'fictional-alex', displayName: 'Alex Rivera', avatarUri: null, lastInteractionAt: null, contentCount: 4 },
  ],
  contentStatus: 'ok' as const,
};
const meta = {
  title: 'Components/Search results panel',
  component: SearchResultsPanel,
  args: { results, query: 'Alex', mode: 'full' },
  parameters: { productionOwner: 'src/renderer/src/components/SearchResultsPanel.tsx' },
} satisfies Meta<typeof SearchResultsPanel>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Full: Story = {};
export const Dropdown: Story = { args: { mode: 'dropdown' } };
export const FilePages: Story = {
  args: {
    query: 'route',
    results: {
      contacts: [],
      contentStatus: 'ok',
      files: [
        {
          id: 'fictional-file',
          revision: 'fictional-revision',
          page: 2,
          pageCount: 6,
          title: 'Rail brochure.pdf',
          source: 'added',
          recordId: null,
          accountId: null,
          snippet: 'Route map and station labels',
          matchedBy: 'both',
          pages: [2, 5],
        },
      ],
    },
  },
};
export const Empty: Story = { args: { results: { contacts: [], contentStatus: 'ok' }, query: 'No match' } };
export const Unavailable: Story = { args: { results: { contacts: [], contentStatus: 'unavailable' } } };
export const IndexingStatus: StoryObj = { render: () => <SearchStatus failed={false} contentStatus="indexing" /> };
export const FailedStatus: StoryObj = { render: () => <SearchStatus failed contentStatus="unavailable" /> };
