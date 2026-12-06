import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';

const meta = { title: 'Screens/Search', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Search: Story = { parameters: { briefRoute: '/search' } };
