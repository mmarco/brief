import type { Meta, StoryObj } from '@storybook/react-vite';
import AudioPreview from './AudioPreview';

const meta = { title: 'Components/Readers/AudioPreview', component: AudioPreview } satisfies Meta<typeof AudioPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const LocalSample: Story = {
  args: {
    label: 'Quiet sample',
    mimeType: 'audio/wav',
    url: 'data:audio/wav;base64,UklGRiwAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQgAAACAgICAgICAgA==',
  },
};
