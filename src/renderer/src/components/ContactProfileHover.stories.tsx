import { InboxSenderCard } from './inbox/InboxSenderCard';
import '../styles/inbox.css';
import { ContactOrigin } from './NavigationLink';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { contactDetail } from '../../preview/data/details';
import { ContactProfileHover, ContactProfileLinks } from './ContactProfileHover';
import '../styles/contact.css';
const meta = { title: 'Components/Contacts/Contact profile hover', component: ContactProfileHover } satisfies Meta<
  typeof ContactProfileHover
>;
export default meta;
export const Mention: StoryObj<typeof meta> = {
  args: { contacts: [{ id: 'preview-contact-maya', displayName: 'Maya' }], children: '@Maya' },
};
export const SharedAddress: StoryObj<typeof meta> = {
  args: {
    contacts: [
      { id: 'maya', displayName: 'Maya Chen' },
      { id: 'sam', displayName: 'Sam Chen' },
    ],
    identity: 'family@example.test',
    children: 'family@example.test',
  },
};

export const NoContact: StoryObj<typeof meta> = {
  args: {
    contacts: [],
    unresolved: {
      identifier: '+1 (555) 014-2290',
      searchValue: '+15550142290',
      suggestedName: 'Lena',
      source: 'whatsapp',
      conversationLabel: 'Harbor Lofts Residents',
    },
    children: '+1 (555) 014-2290',
  },
};

const ada = { id: 'ada', displayName: 'Ada Chen' };
const adaDetail = contactDetail({ ...ada, avatarUri: null, lastInteractionAt: null, contentCount: 0 });

export const ResolvedIdentityRow: StoryObj = {
  render: () => (
    <div className="contact-profile-card">
      <ContactProfileLinks contacts={[ada]} identity="ada@example.test" loadedProfile={{ detail: adaDetail }} />
    </div>
  ),
};

export const UnavailableIdentityRow: StoryObj = {
  render: () => (
    <div className="contact-profile-card">
      <ContactProfileLinks contacts={[ada]} identity="ada@example.test" loadedProfile={{ detail: null }} />
    </div>
  ),
};

export const SharedIdentityRow: StoryObj = {
  render: () => (
    <div className="contact-profile-card">
      <ContactProfileLinks contacts={[ada, { id: 'ben', displayName: 'Ben Chen' }]} identity="family@example.test" />
    </div>
  ),
};

export const ChannelAuthor: StoryObj = {
  render: () => (
    <ContactOrigin.Provider value={{ source: 'slack', accountId: 'preview-slack' }}>
      <ContactProfileHover contacts={[ada]}>{ada.displayName}</ContactProfileHover>
    </ContactOrigin.Provider>
  ),
};

export const SenderCard: StoryObj = {
  render: () => (
    <div style={{ width: 344 }}>
      <InboxSenderCard
        contacts={[ada]}
        loadedProfile={{ detail: adaDetail }}
        contactName={ada.displayName}
        contact={{
          level: 'never',
          explicit: false,
          source: { kind: 'favorites' },
          inherited: { level: 'never', source: { kind: 'favorites' } },
        }}
        source="gmail"
        place="alex@northwind.example"
        onSave={async () => {}}
        onReset={async () => {}}
      />
    </div>
  ),
};
