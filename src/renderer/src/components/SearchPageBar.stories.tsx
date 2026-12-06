import { createRef } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { SearchPageBar } from './SearchPageBar';

const meta = {
  title: 'Components/Search page bar',
  component: SearchPageBar,
  args: { inputRef: createRef<HTMLInputElement>() },
  parameters: { productionOwner: 'src/renderer/src/components/SearchPageBar.tsx' },
} satisfies Meta<typeof SearchPageBar>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Empty: Story = {};

/** A selected Contact stays where `@` was typed: here between "planning" and "notes". */
export const WithContact: Story = {
  parameters: { briefRoute: '/search?q=planning%20notes&contact=preview-contact-maya&contactAt=9' },
};
