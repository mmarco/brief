import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';

const meta = { title: 'Screens/Settings', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const General: Story = { parameters: { briefRoute: '/settings/general' } };
export const People: Story = { parameters: { briefRoute: '/settings/people' } };
export const SearchAndAssistant: Story = { parameters: { briefRoute: '/settings/search-and-assistant' } };
export const Apple: Story = { parameters: { briefRoute: '/settings/apple' } };
export const Google: Story = { parameters: { briefRoute: '/settings/google' } };
export const Microsoft: Story = { parameters: { briefRoute: '/settings/microsoft' } };
export const Slack: Story = { parameters: { briefRoute: '/settings/slack' } };
export const Obsidian: Story = { parameters: { briefRoute: '/settings/obsidian' } };
export const Whatsapp: Story = { parameters: { briefRoute: '/settings/whatsapp' } };
export const Assistant: Story = { parameters: { briefRoute: '/settings/search-and-assistant?tab=ai-provider' } };
