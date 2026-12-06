import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactGroupSuggestionReview } from './ContactGroupSuggestionReview';

const meta = {
  title: 'Components/Contacts/ContactGroupSuggestionReview',
  component: ContactGroupSuggestionReview,
} satisfies Meta<typeof ContactGroupSuggestionReview>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { suggestionId: 'preview-suggested-group', onClose: () => {} } };
