import type { Meta, StoryObj } from '@storybook/react-vite';
import { AttachIdentityForm } from './AttachIdentityForm';

const meta = { title: 'Components/Contacts/AttachIdentityForm', component: AttachIdentityForm } satisfies Meta<
  typeof AttachIdentityForm
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { contactId: 'preview-contact-maya', contactName: 'Maya Chen', onDone: () => {}, onCancel: () => {} },
};
