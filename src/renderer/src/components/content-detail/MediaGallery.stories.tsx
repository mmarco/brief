import type { Meta, StoryObj } from '@storybook/react-vite';
import MediaGallery from './MediaGallery';
import './pane-media-preview.css';
import { mediaExample } from '../../../preview/data/mediaExample';
const meta = { title: 'Components/Readers/MediaGallery', component: MediaGallery } satisfies Meta<typeof MediaGallery>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Image: Story = { args: { manifest: mediaExample } };

export const ReaderPane: Story = {
  decorators: [
    (Story) => (
      <div style={{ height: 'min(480px, 85vh)', width: 'min(640px, 90vw)', position: 'relative' }}>
        <div className="pane-media-preview">
          <Story />
        </div>
      </div>
    ),
  ],
  args: { manifest: mediaExample, pane: { index: 0, count: 1, onIndexChange: () => {} } },
};
