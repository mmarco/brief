import type { Meta, StoryObj } from '@storybook/react-vite';
import { ImportEntry } from './ImportEntry';

const meta = { title: 'Components/Settings/ImportEntry', component: ImportEntry } satisfies Meta<typeof ImportEntry>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    view: {
      steps: [
        { label: 'Read account', state: 'done' },
        { label: 'Import messages', state: 'now', detail: 'Reading Inbox' },
      ],
      reach: null,
      facts: ['Updated just now'],
    },
  },
};
