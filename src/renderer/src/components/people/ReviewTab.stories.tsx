import type { Meta, StoryObj } from '@storybook/react-vite';
import { ReviewTab } from './ReviewTab';
import { REVIEW_NAME_MATCH } from '../../../preview/data/people';

const meta = { title: 'Components/People/ReviewTab', component: ReviewTab } satisfies Meta<typeof ReviewTab>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    review: { newSenders: 1, samePerson: 0, suggestedGroups: 0, total: 1, incomplete: false },
    item: null,
    onItem: () => {},
  },
};
export const SimilarNames: StoryObj<typeof meta> = {
  args: {
    review: { newSenders: 1, samePerson: 1, suggestedGroups: 0, total: 2, incomplete: false },
    item: `name-match:${REVIEW_NAME_MATCH.contactId}`,
    onItem: () => {},
  },
};
