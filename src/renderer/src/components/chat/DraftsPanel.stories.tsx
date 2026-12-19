import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import type { InboxOutboxRow } from '../../../../shared/web/inboxConversations';
import { DraftsPanel } from './DraftsPanel';

const now = Date.now();
const draft = (
  draftId: string,
  source: InboxOutboxRow['source'],
  to: string,
  excerpt: string,
  minutesAgo: number,
): InboxOutboxRow => ({
  id: `draft:${draftId}`,
  kind: 'local-draft',
  source,
  accountId: `${source}-account`,
  recordId: null,
  draftId,
  to,
  subject: null,
  excerpt,
  timestamp: now - minutesAgo * 60_000,
  conversation: null,
});

const meta = {
  title: 'Components/Chat/DraftsPanel',
  component: DraftsPanel,
  args: { onChoose: fn(), onClose: fn() },
  decorators: [
    (Story) => (
      <div style={{ width: 296 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DraftsPanel>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SeveralDraftsOneOpen: Story = {
  args: {
    drafts: [
      draft('wa-priya', 'whatsapp', 'Priya', 'See you at the station at six, I have the tickets', 12),
      draft('slack-design', 'slack', '#design', 'The new layout is ready for review', 45),
      draft('imsg-sam', 'imessage', 'Sam', 'Call me when you land', 60 * 26),
    ],
    openDraftId: 'wa-priya',
  },
};

export const Empty: Story = { args: { drafts: [], openDraftId: null } };
