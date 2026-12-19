import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChatMessage, ChatToolCall } from '../../../../shared/web/types';
import { AnswerMessage } from './AnswerMessage';
import { ToolCallBlock } from './ToolCallBlock';

const now = Date.now();
const answer: ChatMessage = {
  id: 'storybook-answer',
  chatId: 'storybook-ask',
  parentId: 'storybook-question',
  siblingIndex: 0,
  siblingCount: 1,
  role: 'assistant',
  content: 'Maya proposed a quieter Inbox, clearer priority groups, and faster access to the current conversation.',
  status: 'complete',
  finish: 'stop',
  error: null,
  provider: 'anthropic',
  modelId: 'claude-sonnet-5',
  tier: 1,
  downgradeReason: null,
  inputTokens: 128,
  outputTokens: 76,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  citationsRemoved: false,
  notice: null,
  createdAt: now - 60_000,
  updatedAt: now,
};
const call: ChatToolCall = {
  id: 'storybook-tool',
  messageId: answer.id,
  seq: 1,
  name: 'search',
  arguments: { query: 'Atlas review' },
  status: 'ok',
  error: null,
  resultText: JSON.stringify({ records: [{ id: 'storybook-record' }] }),
  recordIds: ['storybook-record'],
  startedAt: now - 10_000,
  finishedAt: now - 9_000,
};

const meta = { title: 'Components/Ask/Answer', component: AnswerMessage } satisfies Meta<typeof AnswerMessage>;
export default meta;
type Story = StoryObj<typeof meta>;
const actions = {
  titleById: new Map<string, string>(),
  noSources: true,
  onStop: () => {},
  onRegenerate: () => {},
  onCopy: () => {},
};

export const Complete: Story = { args: { ...actions, message: answer } };
export const TaggedContact: Story = {
  args: {
    ...actions,
    message: { ...answer, content: '@Maya Chen recommended a quieter Inbox and clearer priority groups.' },
    contacts: [{ id: 'preview-contact-maya', displayName: 'Maya Chen' }],
  },
};
export const Streaming: Story = {
  args: {
    ...actions,
    message: { ...answer, status: 'streaming', finish: null, content: 'Maya proposed a quieter Inbox and…' },
  },
};
export const Failed: Story = {
  args: {
    ...actions,
    message: { ...answer, status: 'error', finish: null, error: 'The backend could not complete this answer.' },
  },
};
export const WithToolActivity: Story = { args: { ...actions, message: answer, toolCalls: [call] } };
export const PaneVariant: Story = { args: { ...actions, message: answer, variant: 'pane' } };

export const LiveFilePageCitation: Story = {
  args: {
    ...actions,
    message: { ...answer, content: 'The itinerary starts on page 3. {{cite:file:added%3Aitinerary:r2:3}}' },
    titleById: new Map([['file:added%3Aitinerary:r2:3', 'Itinerary.pdf, page 3']]),
    hrefById: new Map([['file:added%3Aitinerary:r2:3', '/knowledge?file=added%3Aitinerary&revision=r2&page=3']]),
  },
};

export const SavedFilePageCitation: Story = {
  args: {
    ...actions,
    message: { ...answer, content: 'The itinerary starts on page 3. {{cite:file:added%3Aitinerary:r2:3}}' },
    titleById: new Map([['file:added%3Aitinerary:r2:3', 'Itinerary.pdf, page 3 (saved excerpt)']]),
    hrefById: new Map([['file:added%3Aitinerary:r2:3', '/ask/storybook-ask/files/storybook-file-evidence']]),
  },
};

export const ToolCallDetails: StoryObj = {
  render: () => (
    <ToolCallBlock call={call} titleFor={() => 'Atlas review'} hrefFor={() => '/content/storybook-record'} />
  ),
};
