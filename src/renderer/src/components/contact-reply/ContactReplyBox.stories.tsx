import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ContactDetail } from '../../../../shared/web/types';
import { PEOPLE, ACCOUNTS } from '../../../preview/data/cast';
import { mailComposerHandlers } from '../../../preview/featureFixtures';
import { brief } from '../../lib/brief';
import { ContactReplyBox, StepNotice } from './ContactReplyBox';

function Example(): JSX.Element {
  const [contact, setContact] = useState<ContactDetail | null>(null);
  useEffect(() => {
    let live = true;
    void brief()
      .getContact(PEOPLE.maya.id)
      .then((detail) => {
        if (live) setContact(detail);
      });
    return () => {
      live = false;
    };
  }, []);
  return (
    <div style={{ maxWidth: 700, padding: 16 }}>
      {contact ? <ContactReplyBox contact={contact} /> : <p>Loading Maya’s contact…</p>}
    </div>
  );
}

const meta = {
  title: 'Components/Contacts/Contact Reply Box',
  component: ContactReplyBox,
  parameters: {
    briefHandlers: {
      ...mailComposerHandlers(),
      contactReplyChannels: () => [
        {
          source: 'gmail',
          accountId: ACCOUNTS.gmail.id,
          accountLabel: ACCOUNTS.gmail.label,
          address: 'maya@northwind.example',
          label: 'maya@northwind.example',
          conversation: null,
          lastUsedAt: Date.now() - 86_400_000,
          chosenAt: null,
          draftRef: null,
        },
      ],
      setContactReplyChannel: () => undefined,
    },
  },
} satisfies Meta<typeof ContactReplyBox>;
export default meta;
type Story = StoryObj;

export const MailChannel: Story = { render: () => <Example /> };
export const ChannelNeedsAttention = {
  render: () => (
    <StepNotice step={{ text: 'Connect the account to reply.', link: 'Open Settings', href: '/settings/google' }} />
  ),
};
