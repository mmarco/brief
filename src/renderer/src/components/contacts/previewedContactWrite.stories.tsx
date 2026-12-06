import type { Meta, StoryObj } from '@storybook/react-vite';
import { PreviewedWriteFooter } from './previewedContactWrite';
const meta = { title: 'Components/Contacts/Contact change footer', component: PreviewedWriteFooter } satisfies Meta<
  typeof PreviewedWriteFooter
>;
export default meta;
export const ReadOnlyPreview: StoryObj<typeof meta> = {
  args: {
    write: { refusal: null, refusalCode: null, error: null, busy: false, run: () => {}, reviewAgain: () => {} },
    testId: 'contact-change',
    confirmLabel: 'Reset details',
    failurePrefix: 'Could not reset',
    onCancel: () => {},
  },
};
