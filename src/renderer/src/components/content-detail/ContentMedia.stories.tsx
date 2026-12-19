import { PaneMediaPreview } from './PaneMediaPreview';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ContentMedia } from './ContentMedia';
import { mediaExample } from '../../../preview/data/mediaExample';
const meta = { title: 'Components/Readers/ContentMedia', component: ContentMedia } satisfies Meta<typeof ContentMedia>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Image: Story = {
  args: { recordId: mediaExample.recordId, accountId: mediaExample.accountId, fileState: 'downloaded' },
  parameters: { briefHandlers: { contentMedia: () => mediaExample } },
};

export const ReaderPane: Story = {
  args: { ...Image.args, compact: true },
  parameters: { briefHandlers: { contentMedia: () => mediaExample } },
  decorators: [
    (Story) => (
      <section style={{ height: 480 }}>
        <PaneMediaPreview readerKey="photo">
          <Story />
        </PaneMediaPreview>
      </section>
    ),
  ],
};
