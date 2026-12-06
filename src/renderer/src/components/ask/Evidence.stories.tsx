import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ContextItem } from '../../../../shared/web/types';
import { CitationPreviewCard } from './CitationPreview';
import { SavedSourcesRail } from './SavedSourcesRail';

const now = Date.now();
const copy: ContextItem = {
  id: 'storybook-copy',
  chatId: 'storybook-ask',
  messageId: 'storybook-answer',
  contentId: 'storybook-record',
  origin: 'retrieval',
  attachedAt: now,
  sourceRemoved: false,
  toolCallId: null,
  sentAs: 'whole',
  entry: {
    contentId: 'storybook-record',
    source: 'gmail',
    title: 'Atlas review notes',
    timestamp: now - 86_400_000,
    context: 'work',
    threadId: null,
    bodyStatus: 'ok',
    deepLink: null,
    participants: [],
    metadataLines: [],
    topics: [],
    bodyMd: 'Maya proposed a quieter Inbox and clearer priority groups.',
  },
};

const meta = { title: 'Components/Ask/Saved Evidence' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const CitationCard: Story = {
  render: () => <CitationPreviewCard item={copy} href="/content/storybook-record" now={now} />,
};
export const PurgedCitation: Story = {
  render: () => (
    <CitationPreviewCard
      item={{ ...copy, lifecycle: 'deleted-from-brief' }}
      href="/content/storybook-record"
      now={now}
    />
  ),
};
export const EmptySources: Story = { render: () => <SavedSourcesRail chat={null} /> };
