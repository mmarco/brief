import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ConversationSend } from '../../lib/useConversationSends';
import { SentMessageState } from './SentMessageState';
import { discussionHandlers } from '../../../preview/data/chatExamples';

const part = (extra: Partial<ConversationSend>): ConversationSend => ({
  partId: 'part',
  source: 'whatsapp',
  dispatchedAt: 1,
  nativeMessageId: null,
  state: 'sent',
  service: null,
  batchId: 'batch',
  revision: 2,
  accountId: 'account',
  draftId: 'draft',
  kind: 'text',
  text: null,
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

const meta = {
  title: 'Components/Chat/SentMessageState',
  component: SentMessageState,
  parameters: { briefHandlers: discussionHandlers },
  args: { send: part({}), ...actions },
} satisfies Meta<typeof SentMessageState>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Sending: Story = { args: { send: part({ state: 'sending' }) } };
export const Sent: Story = { args: { send: part({ state: 'sent', nativeMessageId: 'native' }) } };
export const SentNotInHistoryYet: Story = {
  args: { send: part({ source: 'slack', state: 'sent', nativeMessageId: '1.0001', syncPending: true }) },
};
export const NotSent: Story = {
  args: { send: part({ state: 'not-sent', errorCode: 'whatsapp-send-preflight-failed' }) },
};
export const NotConfirmed: Story = { args: { send: part({ state: 'uncertain', errorCode: 'offline' }) } };
export const NotConfirmedBeforeRemaining: Story = {
  args: { send: part({ state: 'uncertain', remaining: 'after-check' }) },
};
export const InterruptedBatch: Story = { args: { send: part({ state: 'sent', remaining: 'ready' }) } };
export const WaitingToSend: Story = { args: { send: part({ state: 'waiting', remaining: 'ready' }) } };
export const SlackBeforeSend: Story = { args: { send: part({ source: 'slack', state: 'waiting' }) } };
export const SmsSent: Story = { args: { send: part({ source: 'imessage', service: 'SMS', state: 'sent' }) } };
export const MessagesAutomationDenied: Story = {
  args: {
    send: part({
      source: 'imessage',
      service: 'iMessage',
      state: 'not-sent',
      errorCode: 'imessage-automation-denied',
      remaining: 'ready',
    }),
  },
};
export const Superseded: Story = { args: { send: part({ state: 'uncertain', superseded: true }) } };
export const GroupCreationNotConfirmed: Story = {
  args: {
    send: part({ kind: 'create-group', state: 'uncertain', group: { result: null, userSelectedGroupJid: null } }),
  },
};
export const SlackSendAgainPreview: Story = {
  args: {
    send: part({ source: 'slack', state: 'uncertain' }),
    prepareSendAgain: async () => ({ body: 'See you at 6.', version: 3 }),
    draftVersion: 3,
  },
};
