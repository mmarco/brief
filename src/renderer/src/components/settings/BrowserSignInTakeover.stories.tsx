import type { Meta, StoryObj } from '@storybook/react-vite';
import { fn } from 'storybook/test';
import { BrowserSignInTakeover } from './BrowserSignInTakeover';

const meta = {
  title: 'Components/Settings/BrowserSignInTakeover',
  component: BrowserSignInTakeover,
  parameters: { layout: 'fullscreen' },
  args: { onCancel: fn() },
} satisfies Meta<typeof BrowserSignInTakeover>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Opening: Story = { args: { view: { provider: 'google', phase: 'opening' } } };
export const ChromeOpen: Story = { args: { view: { provider: 'whatsapp', phase: 'open' } } };
export const Checking: Story = { args: { view: { provider: 'microsoft', phase: 'checking' } } };
export const Repair: Story = { args: { view: { provider: 'google', multipleAccounts: true, phase: 'opening' } } };
