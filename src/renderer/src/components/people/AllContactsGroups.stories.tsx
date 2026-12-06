import type { Meta, StoryObj } from '@storybook/react-vite';
import { AllContactsGroups } from './AllContactsGroups';

const meta = { title: 'Components/People/AllContactsGroups', component: AllContactsGroups } satisfies Meta<
  typeof AllContactsGroups
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { review: { newSenders: 1, samePerson: 0, suggestedGroups: 0, total: 1, incomplete: false }, listToggle: null },
};
