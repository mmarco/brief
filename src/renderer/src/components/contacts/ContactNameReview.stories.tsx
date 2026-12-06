import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactNameReview } from './ContactNameReview';

const meta = { title: 'Components/Contacts/ContactNameReview', component: ContactNameReview } satisfies Meta<
  typeof ContactNameReview
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    contactId: 'preview-contact-maya',
    identifier: 'maya@example.test',
    identity: { kind: 'email', value: 'maya@example.test' },
    onChanged: () => {},
    onLink: () => {},
  },
};
