import type { Meta, StoryObj } from '@storybook/react-vite';
import MediaGallery from './MediaGallery';
import { mediaExample } from '../../../preview/data/mediaExample';
const meta = { title: 'Components/Readers/MediaGallery', component: MediaGallery } satisfies Meta<typeof MediaGallery>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Image: Story = { args: { manifest: mediaExample } };
