import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactNameLinkReview } from './ContactNameLinkReview';

const meta = { title: 'Components/Contacts/ContactNameLinkReview', component: ContactNameLinkReview } satisfies Meta<
  typeof ContactNameLinkReview
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    contactId: 'preview-contact-maya',
    identity: { kind: 'email', value: 'maya@example.test' },
    onChanged: () => {},
    onCancel: () => {},
  },
};
