import { slackAttempt } from '../../../preview/data/chatExamples';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatStateProvider } from '../../lib/chatState';
import { chatComposerHandlers, storyChatDraft, storyChatTarget } from '../../../preview/featureFixtures';
import { ChatComposer, TeamsDraftComposer, NewTeamsComposer } from './ChatComposer';
import { Button } from '../ui/button';
import type { ChatDraft } from '../../../../shared/web/chat';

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
export const TimelineReadyToWrite: Story = {
  args: { initial: null, target: storyChatTarget, timeline: true, offerSend: true },
};
export const LabeledSlackLink: Story = {
  args: {
    initial: { ...storyChatDraft, body: 'Review [the guide](https://example.com/guide) before Friday.' },
    target: storyChatTarget,
    timeline: true,
    offerSend: true,
  },
};
export const TimelineFormattedDraft: Story = {
  args: {
    initial: { ...storyChatDraft, body: '*The proof* is ready for review.' },
    target: storyChatTarget,
    timeline: true,
    offerSend: true,
  },
};
export const WhatsAppFormattedReply: Story = {
  args: {
    initial: {
      ...storyChatDraft,
      source: 'whatsapp',
      nativeConversationId: '123@s.whatsapp.net',
      body: '*The proof* is _ready_.',
    },
    target: { ...storyChatTarget, source: 'whatsapp', nativeConversationId: '123@s.whatsapp.net' },
    timeline: true,
    offerSend: true,
  },
};
export const NewMessageSlack: Story = {
  args: {
    initial: storyChatDraft,
    target: storyChatTarget,
    newMessage: true,
    offerSend: true,
    conversationLabel: {
      conversation: {
        source: 'slack',
        accountId: storyChatTarget.accountId,
        nativeConversationId: storyChatTarget.nativeConversationId!,
      },
      label: 'Atlas review',
    },
  },
};
// messaging-polish D8: one clean card. To, the message, attachment chips (name, short size, Remove), then the footer
// with the action icons, the save state, Discard and Send. No send preview, status panel or byte counts.
const storyWhatsappPeer = '14155550100@s.whatsapp.net';
const storyWhatsappDraft: ChatDraft = {
  ...storyChatDraft,
  source: 'whatsapp',
  nativeConversationId: storyWhatsappPeer,
  body: 'Here is the Atlas review for Thursday.',
  files: [
    {
      id: 'storybook-atlas-review',
      draftId: storyChatDraft.id,
      filename: 'Atlas review.pdf',
      bytes: 1258291,
      state: 'ready',
      error: null,
    },
  ],
  whatsappPreparation: {
    version: 1,
    recipientProofs: [],
    conversationJid: storyWhatsappPeer,
    group: null,
    quote: null,
    mentions: [],
  },
};
const whatsappPreviewHandlers = (documentFallback: boolean) => ({
  ...chatComposerHandlers,
  chatDraft: () => storyWhatsappDraft,
  chatDraftForConversation: () => storyWhatsappDraft,
  whatsappSendAction: () => ({
    state: 'preview' as const,
    draftId: storyWhatsappDraft.id,
    revision: storyWhatsappDraft.revision,
    previewId: 'storybook-preview',
    files: [{ id: 'storybook-atlas-review', presentation: 'document' as const, documentFallback }],
  }),
});
export const NewMessageWhatsAppWithFile: Story = {
  args: {
    initial: storyWhatsappDraft,
    target: { ...storyChatTarget, source: 'whatsapp', nativeConversationId: storyWhatsappPeer },
    newMessage: true,
    offerSend: true,
    conversationLabel: {
      conversation: {
        source: 'whatsapp',
        accountId: storyChatTarget.accountId,
        nativeConversationId: storyWhatsappPeer,
      },
      label: 'Maya Chen',
    },
    trailing: (
      <Button variant="secondary" size="compact">
        Discard
      </Button>
    ),
  },
  parameters: { briefHandlers: whatsappPreviewHandlers(false) },
};
export const NewMessageWhatsAppDocumentFallback: Story = {
  args: NewMessageWhatsAppWithFile.args,
  parameters: { briefHandlers: whatsappPreviewHandlers(true) },
};
const storyImessageConversation = 'iMessage;-;+14155550100';
const storyImessageDraft: ChatDraft = {
  ...storyChatDraft,
  source: 'imessage',
  nativeConversationId: storyImessageConversation,
  body: 'Running five minutes late.',
};
const imessageHandlers = {
  ...chatComposerHandlers,
  chatDraft: () => storyImessageDraft,
  chatDraftForConversation: () => storyImessageDraft,
};
/** The service in use shows beside Send. */
export const MessagesSmsBesideSend: Story = {
  args: {
    initial: storyImessageDraft,
    target: { ...storyChatTarget, source: 'imessage', nativeConversationId: storyImessageConversation },
    offerSend: true,
    imessageService: 'sms',
    conversationLabel: {
      conversation: {
        source: 'imessage',
        accountId: storyChatTarget.accountId,
        nativeConversationId: storyImessageConversation,
      },
      label: 'Maya Chen',
    },
  },
  parameters: { briefHandlers: imessageHandlers },
};
/** Messages reports the service as unknown: Send is blocked and one line beside it says why. */
export const MessagesServiceUnknown: Story = {
  args: { ...MessagesSmsBesideSend.args, imessageService: null },
  parameters: { briefHandlers: imessageHandlers },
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

export const TeamsReplyDraft: Story = {
  args: SavedDraft.args,
  parameters: {
    briefHandlers: {
      getTeamsDraft: async () => ({
        account: 'work',
        conversation: 'design',
        root: 'post',
        version: 1,
        generation: 1,
        body: 'I can share the notes tomorrow.',
      }),
      saveTeamsDraft: async (draft: unknown) => draft,
    },
  },
  render: () => (
    <TeamsDraftComposer target={{ account: 'work', conversation: 'design', root: 'post' }} label="Reply in thread" />
  ),
};

export const TeamsVerifiedReply: Story = {
  args: SavedDraft.args,
  parameters: {
    briefHandlers: {
      getTeamsDraft: async () => ({
        account: 'work',
        conversation: 'design',
        root: 'post',
        version: 1,
        generation: 1,
        body: 'I can share the notes tomorrow.',
      }),
      saveTeamsDraft: async (draft: unknown) => draft,
      getTeamsRecipients: async () => [{ id: 'mina', name: 'Mina Torres' }],
      pickTeamsFiles: async () => [{ id: 'held-notes', name: 'Research notes.pdf' }],
      teamsAction: async () => 'refused',
    },
  },
  render: () => (
    <TeamsDraftComposer
      target={{ account: 'work', conversation: 'design', root: 'post' }}
      label="Reply in thread"
      destination={{ id: 'design', name: 'Product design', kind: 'channel', teamId: 'north' }}
      permissions={{ send: true, mentions: true, files: true, owned: [] }}
    />
  ),
};

export const TeamsNewGroup: Story = {
  args: SavedDraft.args,
  parameters: {
    briefHandlers: {
      getTeamsRecipients: async () => [
        { id: 'mina', name: 'Mina Torres' },
        { id: 'lee', name: 'Lee Chen' },
      ],
      teamsAction: async () => 'uncertain',
    },
  },
  render: () => <NewTeamsComposer account="work" />,
};

export const TeamsNewGroupSyncing: Story = {
  args: SavedDraft.args,
  parameters: {
    briefHandlers: {
      getTeamsRecipients: async () => [
        { id: 'mina', name: 'Mina Torres' },
        { id: 'lee', name: 'Lee Chen' },
      ],
      teamsAction: async (request: { attempt: string }) => ({
        state: 'confirmed',
        attempt: request.attempt,
        conversationId: 'new-group',
        messageId: 'first-message',
      }),
    },
  },
  render: () => <NewTeamsComposer account="work" />,
};

export const Sending: Story = {
  args: { initial: storyChatDraft, target: storyChatTarget, offerSend: true, timeline: true },
  parameters: {
    briefHandlers: {
      ...chatComposerHandlers,
      slackSendAttempts: () => ({
        items: [
          {
            ...slackAttempt,
            draftId: storyChatDraft.id,
            draftRevision: storyChatDraft.revision,
            state: 'dispatching',
            error: null,
          },
        ],
        nextCursor: null,
      }),
    },
  },
};

export const DraftAfterSend: Story = {
  args: Sending.args,
  parameters: {
    briefHandlers: {
      ...chatComposerHandlers,
      slackSendAttempts: () => ({
        items: [{ ...slackAttempt, draftId: 'previous', state: 'acknowledged', published: true, error: null }],
        nextCursor: null,
      }),
    },
  },
};
