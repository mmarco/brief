import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChatMessageView } from './ChatMessageView';
import { discussionHandlers, message } from '../../../preview/data/chatExamples';
const meta = {
  title: 'Components/Chat/ChatMessageView',
  component: ChatMessageView,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof ChatMessageView>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { message } };

export const ContactConversation: StoryObj<typeof meta> = {
  args: {
    actionLayout: 'above-body',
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
