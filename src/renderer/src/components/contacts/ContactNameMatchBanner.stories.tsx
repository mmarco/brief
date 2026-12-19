import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactNameMatchBanner } from './ContactNameMatchBanner';

const meta = {
  title: 'Components/Contacts/Contact name match banner',
  component: ContactNameMatchBanner,
  args: { contactId: 'preview-maya', otherCount: 1 },
} satisfies Meta<typeof ContactNameMatchBanner>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OneMatch: Story = {};
export const SeveralMatches: Story = { args: { otherCount: 3 } };
