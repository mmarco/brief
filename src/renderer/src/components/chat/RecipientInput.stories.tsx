import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChatRecipient } from '../../../../shared/web/chat';
import { RecipientInput } from './RecipientInput';

const maya: ChatRecipient = {
  source: 'slack',
  accountId: 'preview-slack',
  nativeId: 'U-MAYA',
  kind: 'slack-user',
  label: 'Maya Chen',
  contactId: 'preview-contact-maya',
};
const jonas: ChatRecipient = {
  source: 'slack',
  accountId: 'preview-slack',
  nativeId: 'U-JONAS',
  kind: 'slack-user',
  label: 'Jonas Berg',
  contactId: 'preview-contact-jonas',
};
const meta = {
  title: 'Components/Chat/RecipientInput',
  component: RecipientInput,
  parameters: {
    briefHandlers: {
      chatRecipients: (_source: string, _accountId: string, query: string) =>
        [maya, jonas].filter((person) => person.label.toLowerCase().includes(query.toLowerCase())),
    },
  },
} satisfies Meta<typeof RecipientInput>;
export default meta;
type Story = StoryObj;

function RecipientsExample(): JSX.Element {
  const [recipients, setRecipients] = useState<ChatRecipient[]>([maya]);
  return (
    <div style={{ maxWidth: 520 }}>
      <RecipientInput source="slack" accountId="preview-slack" recipients={recipients} onChange={setRecipients} />
    </div>
  );
}

export const Example: Story = { render: () => <RecipientsExample /> };
