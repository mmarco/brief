import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatMessageView } from './ChatMessageView';
import { discussionHandlers, message, teamsChannel, teamsMessage } from '../../../preview/data/chatExamples';
import { TeamsChatProvider } from './teamsChat';
import { readerExamples } from '../../../preview/data/readerExamples';
import type { ChatMessage } from '../../../../shared/web/chat';
const meta = {
  title: 'Components/Chat/ChatMessageView',
  component: ChatMessageView,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatMessageView>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { message } };
export const WhatsappAttachmentOnly: StoryObj<typeof meta> = {
  args: {
    message: {
      ...message,
      id: readerExamples.whatsapp.id,
      nativeId: 'preview-photo',
      parentId: null,
      direction: 'incoming',
      conversation: {
        source: 'whatsapp',
        accountId: readerExamples.whatsapp.accountId,
        nativeConversationId: 'family',
      },
      bodyMd: null,
      preview: '',
      detail: {
        ...readerExamples.whatsapp,
        bodyMd: null,
        bodyStatus: 'source-empty',
        albumKey: null,
        hdOfKey: null,
      },
    } as ChatMessage,
  },
};

export const ContactConversation: StoryObj<typeof meta> = {
  args: {
    actionLayout: 'contact',
    message: {
      ...message,
      id: 'preview-contact-incoming',
      conversation: { source: 'imessage', accountId: 'preview-messages', nativeConversationId: 'preview-contact' },
      bodyMd: 'Which entrance should we use?',
    },
  },
  render: (args) => (
    <div className="contact-conversation">
      <div className="contact-conversation__source-message">
        <ChatMessageView {...args} displaySender="Maya Chen" />
      </div>
      <div className="contact-conversation__source-message">
        <ChatMessageView
          {...args}
          message={{
            ...args.message,
            id: 'preview-contact-outgoing',
            nativeId: 'preview-reply',
            direction: 'outgoing',
            bodyMd: 'I’ll meet you at the east entrance.',
          }}
        />
      </div>
    </div>
  ),
};

/** A Teams channel post in the shared view: its file, and the Teams actions the held grant allows in Show more. */
export const TeamsPost: StoryObj<typeof meta> = {
  args: { message: teamsMessage({ direction: 'outgoing', files: ['interview-notes.pdf'], replyCount: 2 }) },
  parameters: {
    briefHandlers: {
      ...discussionHandlers,
      readTeamsView: () => ({
        accounts: [{ key: 'tenant:alex', address: 'alex@northwind.example' }],
        conversations: [
          { id: teamsChannel.nativeConversationId, kind: 'channel', teamId: 'team', name: 'Product design' },
        ],
        messages: [],
        more: false,
        older: false,
      }),
      teamsMessagePermissions: () => ({ send: true, owned: [{ id: 'post', revision: 1, edit: false, delete: true }] }),
    },
  },
  render: (args) => (
    <TeamsChatProvider accountKey="tenant:alex" conversation={teamsChannel.nativeConversationId} revision={0}>
      <ChatMessageView {...args} />
    </TeamsChatProvider>
  ),
};
