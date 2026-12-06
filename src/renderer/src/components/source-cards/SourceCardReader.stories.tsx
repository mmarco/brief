import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceCardReader } from './SourceCardReader';

const meta = { title: 'Components/Source-cards/SourceCardReader', component: SourceCardReader } satisfies Meta<
  typeof SourceCardReader
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    source: 'apple-contacts',
    title: 'Maya Chen',
    accountLabel: 'Work',
    contactId: 'preview-contact-maya',
    children: <p>Design lead</p>,
    importFields: [{ label: 'Source', value: 'Contacts' }],
  },
};
