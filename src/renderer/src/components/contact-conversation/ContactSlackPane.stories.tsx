import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactSlackPane } from './ContactSlackPane';

const meta = { title: 'Components/Contact-conversation/ContactSlackPane', component: ContactSlackPane } satisfies Meta<
  typeof ContactSlackPane
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { contactId: 'preview-contact-maya', recordId: 'preview-slack-roadmap', onClose: () => {} },
};
