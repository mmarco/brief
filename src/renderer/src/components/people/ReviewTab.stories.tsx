import type { Meta, StoryObj } from '@storybook/react-vite';
import { ReviewTab } from './ReviewTab';

const meta = { title: 'Components/People/ReviewTab', component: ReviewTab } satisfies Meta<typeof ReviewTab>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    review: { newSenders: 1, samePerson: 0, suggestedGroups: 0, total: 1, incomplete: false },
    item: null,
    onItem: () => {},
  },
};
