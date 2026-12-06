import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';

const meta = { title: 'Screens/People', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Directory: Story = { parameters: { briefRoute: '/contacts?view=all' } };
export const Groups: Story = { parameters: { briefRoute: '/contacts?view=all&list=groups' } };
export const Review: Story = { parameters: { briefRoute: '/contacts?view=review' } };
export const Attention: Story = { parameters: { briefRoute: '/contacts?view=attention' } };
export const MessageTypes: Story = { parameters: { briefRoute: '/contacts?view=attention&rules=messages' } };
export const Contact: Story = { parameters: { briefRoute: '/contact/preview-contact-maya' } };
export const Identities: Story = { parameters: { briefRoute: '/contacts/identities' } };
