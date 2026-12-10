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
