import type { Meta, StoryObj } from '@storybook/react-vite';
import { NewGroupForm } from './NewGroupForm';

const meta = { title: 'Components/Contacts/NewGroupForm', component: NewGroupForm } satisfies Meta<typeof NewGroupForm>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: {
    run: (work) => {
      void work();
    },
  },
};
