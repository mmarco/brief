import type { Meta, StoryObj } from '@storybook/react-vite';
import { ReceiverParties } from './ReceiverParties';

const meta = { title: 'Components/Readers/ReceiverParties', component: ReceiverParties } satisfies Meta<
  typeof ReceiverParties
>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Recipients: Story = {
  args: {
    rows: [
      ['From', 'Alex Rivera'],
      ['To', 'Maya Chen'],
      ['To', 'Sam Lee'],
    ],
  },
};
