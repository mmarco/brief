import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactEmailPane } from './ContactEmailPane';

const meta = { title: 'Components/Contact-conversation/ContactEmailPane', component: ContactEmailPane } satisfies Meta<
  typeof ContactEmailPane
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { contactId: 'preview-contact-maya', recordId: 'preview-gmail-roadmap', onClose: () => {} },
};
