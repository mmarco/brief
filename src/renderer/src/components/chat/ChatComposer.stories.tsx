import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatStateProvider } from '../../lib/chatState';
import { chatComposerHandlers, storyChatDraft, storyChatTarget } from '../../../preview/featureFixtures';
import { ChatComposer } from './ChatComposer';

const meta = {
  title: 'Components/Chat/Chat Composer',
  component: ChatComposer,
  decorators: [
    (Story) => (
      <ChatStateProvider>
        <div style={{ maxWidth: 680, padding: 16 }}>
          <Story />
        </div>
      </ChatStateProvider>
    ),
  ],
  parameters: { briefHandlers: chatComposerHandlers },
} satisfies Meta<typeof ChatComposer>;
export default meta;
type Story = StoryObj<typeof meta>;

export const SavedDraft: Story = {
  args: { initial: storyChatDraft, target: storyChatTarget, offerSend: false },
};
export const NewDraft: Story = {
  args: { initial: null, target: storyChatTarget, offerSend: false },
};
export const CompactReply: Story = {
  args: {
    initial: { ...storyChatDraft, parentId: 'storybook-parent', body: 'Thanks, Maya.' },
    target: { ...storyChatTarget, parentId: 'storybook-parent' },
    reply: true,
    embedded: true,
    offerSend: false,
  },
};
