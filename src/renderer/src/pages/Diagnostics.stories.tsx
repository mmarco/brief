import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';

const meta = { title: 'Screens/Diagnostics', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Diagnostics: Story = { parameters: { briefRoute: '/__debug' } };
