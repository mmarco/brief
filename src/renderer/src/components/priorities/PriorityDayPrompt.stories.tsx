import type { Meta, StoryObj } from '@storybook/react-vite';
import { PriorityDayPrompt } from './PriorityDayPrompt';
import { PRIORITIES } from '../../../preview/data/priorities';
const meta = { title: 'Components/Priorities/PriorityDayPrompt', component: PriorityDayPrompt } satisfies Meta<
  typeof PriorityDayPrompt
>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { onAnswer: async () => ({ ok: true }), view: { priorities: PRIORITIES, dayPrompt: true } },
};
