import type { Meta, StoryObj } from '@storybook/react-vite';
import { PriorityMatchingStatusLine } from './PriorityMatchingStatusLine';

const meta = {
  title: 'Components/Priorities/PriorityMatchingStatusLine',
  component: PriorityMatchingStatusLine,
} satisfies Meta<typeof PriorityMatchingStatusLine>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { status: { state: 'matching', done: 3, total: 12 } } };
export const Unavailable: StoryObj<typeof meta> = {
  args: { status: { state: 'unavailable', provider: 'anthropic' } },
};
