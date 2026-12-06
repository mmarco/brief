import type { Meta, StoryObj } from '@storybook/react-vite';
import { MergeContactDialog } from './MergeContactDialog';

const meta = { title: 'Components/Contacts/MergeContactDialog', component: MergeContactDialog } satisfies Meta<
  typeof MergeContactDialog
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { contactId: 'preview-contact-maya', otherId: 'preview-contact-sam', onClose: () => {}, onMerged: () => {} },
};
