import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChatView } from '../../../../shared/web/types';
import { useAskSession } from '../../lib/useAskSession';
import { AskTurns } from './AskTurns';

const now = Date.now();
const chat: ChatView = {
  chat: {
    id: 'storybook-turns',
    title: 'Atlas review',
    titleIsCustom: true,
    lastActiveAt: now,
    messageCount: 2,
    hasRemovedSources: false,
    streaming: false,
    draft: '',
    viewAnchorMessageId: null,
    headMessageId: 'storybook-answer',
  },
  messages: [
    {
      id: 'storybook-question',
      chatId: 'storybook-turns',
      parentId: null,
      siblingIndex: 0,
      siblingCount: 1,
      role: 'user',
      content: 'What did @Maya Chen recommend for the Inbox?',
      contactMention: { contactId: 'preview-contact-maya', start: 9, end: 19 },
      status: 'complete',
      finish: 'stop',
      error: null,
      provider: null,
      modelId: null,
      tier: null,
      downgradeReason: null,
      inputTokens: null,
      outputTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      citationsRemoved: false,
      notice: null,
      createdAt: now - 60_000,
      updatedAt: now - 60_000,
    },
    {
      id: 'storybook-answer',
      chatId: 'storybook-turns',
      parentId: 'storybook-question',
      siblingIndex: 0,
      siblingCount: 1,
      role: 'assistant',
      content: '@Maya Chen recommended a quieter Inbox and clearer priority groups.',
      status: 'complete',
      finish: 'stop',
      error: null,
      provider: 'anthropic',
      modelId: 'claude-sonnet-5',
      tier: 1,
      downgradeReason: null,
      inputTokens: 120,
      outputTokens: 42,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      citationsRemoved: false,
      notice: null,
      createdAt: now - 55_000,
      updatedAt: now - 50_000,
    },
  ],
  items: [],
  toolCalls: [],
};

function Example({ skipFirstQuestion = false }: { skipFirstQuestion?: boolean }): JSX.Element {
  const session = useAskSession({ chatId: chat.chat.id, slot: 'storybook-turns' });
  return <AskTurns session={session} citationMaps={new Map()} skipFirstQuestion={skipFirstQuestion} />;
}

const meta = {
  title: 'Components/Ask/Turns',
  component: AskTurns,
  parameters: { briefHandlers: { getChat: () => chat } },
} satisfies Meta<typeof AskTurns>;
export default meta;
type Story = StoryObj;

export const QuestionAndAnswer: Story = { render: () => <Example /> };
export const AnswerOnly: Story = { render: () => <Example skipFirstQuestion /> };
