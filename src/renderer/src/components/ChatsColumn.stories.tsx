import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChatSummary } from '../../../shared/web/types/chats';
import { ChatRow, ChatsColumn } from './ChatsColumn';

const chat: ChatSummary = {
  id: 'preview-roadmap-question',
  title: 'What changed in the roadmap?',
  titleIsCustom: false,
  lastActiveAt: Date.UTC(2026, 11, 4, 11),
  messageCount: 4,
  hasRemovedSources: false,
  streaming: false,
  openingQuestion: 'What changed in the roadmap?',
  answerPreview: 'The review moved to 3 pm, and the team needs comments by Thursday.',
};

const meta = {
  title: 'Components/Chats column',
  component: ChatsColumn,
  args: { now: Date.UTC(2026, 11, 4, 12), onNewConversation: () => undefined, onNavigate: () => undefined },
  parameters: {
    productionOwner: 'src/renderer/src/components/ChatsColumn.tsx',
    briefHandlers: { listChats: () => ({ rows: [chat], nextCursor: null }) },
  },
} satisfies Meta<typeof ChatsColumn>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Conversations: Story = {};

function SavedRow(): JSX.Element {
  const [shown, setShown] = useState(true);
  return (
    <ul className="chats__list">
      {shown && <ChatRow chat={chat} now={Date.UTC(2026, 11, 4, 12)} onDelete={() => setShown(false)} />}
    </ul>
  );
}
export const ConversationRow: StoryObj = { render: () => <SavedRow /> };
