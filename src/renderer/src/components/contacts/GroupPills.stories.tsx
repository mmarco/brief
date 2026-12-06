import type { Meta, StoryObj } from '@storybook/react-vite';
import { GroupPills } from './GroupPills';

const meta = { title: 'Components/Contacts/GroupPills', component: GroupPills } satisfies Meta<typeof GroupPills>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { groups: [{ id: 'team', name: 'Design team', rank: 0, level: 'usual' }] },
};
