import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContactUpcomingEvents } from './ContactUpcomingEvents';

const meta = {
  title: 'Components/Contact-conversation/ContactUpcomingEvents',
  component: ContactUpcomingEvents,
} satisfies Meta<typeof ContactUpcomingEvents>;
export default meta;
export const Example: StoryObj<typeof meta> = {
  args: { contactId: 'preview-contact-maya' },
  render: function Disclosure(args) {
    const [collapsed, setCollapsed] = useState(true);
    return <ContactUpcomingEvents {...args} collapsed={collapsed} onCollapsedChange={setCollapsed} />;
  },
};
