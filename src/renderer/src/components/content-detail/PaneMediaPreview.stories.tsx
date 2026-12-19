import type { Meta, StoryObj } from '@storybook/react-vite';
import { PaneMediaPreview } from './PaneMediaPreview';
import { ContentMedia } from './ContentMedia';
import { mediaExample } from '../../../preview/data/mediaExample';
import { photoHandlers } from '../../../preview/data/readerPhoto';
import { MessageMediaStrip } from './MessageMediaStrip';

const photo = mediaExample.attachments[0]!;
const meta = {
  title: 'Components/Readers/PaneMediaPreview',
  component: PaneMediaPreview,
  args: {
    readerKey: 'reader',
    children: (
      <ContentMedia
        compact
        accountId={mediaExample.accountId}
        recordId={mediaExample.recordId}
        fileState="downloaded"
        onAttachment={() => {}}
      />
    ),
  },
  parameters: {
    briefHandlers: { ...photoHandlers, contactMediaPreviews: () => [mediaExample], contentMedia: () => mediaExample },
  },
  decorators: [
    (Story) => (
      <section style={{ height: 'min(70vh,600px)', width: 'min(100%,760px)', background: 'var(--brief-surface)' }}>
        <Story />
      </section>
    ),
  ],
} satisfies Meta<typeof PaneMediaPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
const open = async (canvas: HTMLElement) => {
  for (let i = 0; i < 120; i++) {
    const trigger = canvas.querySelector<HTMLButtonElement>('.message-media-strip__preview');
    if (trigger) {
      trigger.click();
      return;
    }
    await new Promise(requestAnimationFrame);
  }
  throw new Error('Missing image thumbnail');
};
export const Landscape: Story = { play: async ({ canvasElement }) => open(canvasElement) };
export const Portrait: Story = {
  parameters: {
    briefHandlers: {
      contentMedia: () => ({ ...mediaExample, attachments: [{ ...photo, url: photo.url!.replace('640', '320') }] }),
    },
  },
  play: async ({ canvasElement }) => open(canvasElement),
};
export const NarrowThread: Story = {
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: '100%', height: '100%' }}>
        <Story />
      </div>
    ),
  ],
  play: async ({ canvasElement }) => open(canvasElement),
};
export const Unavailable: Story = {
  args: {
    children: (
      <MessageMediaStrip
        accountId={mediaExample.accountId}
        recordId={mediaExample.recordId}
        files={[photo]}
        onPreview={() => {}}
      />
    ),
  },
  parameters: { briefHandlers: { contentMedia: () => null } },
  play: async ({ canvasElement }) => open(canvasElement),
};
