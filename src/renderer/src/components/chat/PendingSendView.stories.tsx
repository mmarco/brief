import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ConversationSend } from '../../lib/useConversationSends';
import { PendingSendView } from './PendingSendView';
import { SentMessageState } from './SentMessageState';
import { discussionHandlers } from '../../../preview/data/chatExamples';

const part = (extra: Partial<ConversationSend>): ConversationSend => ({
  partId: 'part',
  source: 'whatsapp',
  dispatchedAt: Date.UTC(2026, 11, 18, 17, 16),
  nativeMessageId: null,
  state: 'sending',
  service: null,
  batchId: 'batch',
  revision: 2,
  accountId: 'account',
  draftId: 'draft',
  kind: 'text',
  text: 'See you at the station at six.',
  filename: null,
  errorCode: null,
  superseded: false,
  remaining: 'none',
  batchUnsent: false,
  syncPending: false,
  blocksDraft: false,
  ...extra,
});
const actions = {
  onCheck: () => {},
  onRetry: () => {},
  onSendAgain: () => {},
  onSendRemaining: () => {},
  onCancelRemaining: () => {},
  onDismiss: () => {},
};
const withState = (send: ConversationSend) => ({ send, sendState: <SentMessageState send={send} {...actions} /> });

const meta = {
  title: 'Components/Chat/PendingSendView',
  component: PendingSendView,
  parameters: { briefHandlers: discussionHandlers },
  args: withState(part({})),
} satisfies Meta<typeof PendingSendView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const WhatsAppTextSending: Story = {};
export const WhatsAppTextSent: Story = { args: withState(part({ state: 'sent', nativeMessageId: 'native' })) };
export const WhatsAppFileNotConfirmed: Story = {
  args: withState(
    part({
      partId: 'file',
      kind: 'file',
      text: null,
      filename: 'Route plan.pdf',
      state: 'uncertain',
      errorCode: 'offline',
    }),
  ),
};
export const MessagesSmsInterruptedBatch: Story = {
  args: withState(part({ source: 'imessage', service: 'SMS', state: 'sent', remaining: 'ready' })),
};
export const SlackNotSentInlineTime: Story = {
  args: withState(
    part({ source: 'slack', state: 'not-sent', errorCode: 'offline', text: 'Draft notes are in the doc.' }),
  ),
};
export const WithoutState: Story = { args: { send: part({}), sendState: null } };
