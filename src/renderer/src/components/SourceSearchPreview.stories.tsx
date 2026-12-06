import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceSearchPreview } from './SourceSearchPreview';
import type { PreviewHandlers } from '../../preview/bridge';

const meta = {
  title: 'Components/Search index preview',
  component: SourceSearchPreview,
  parameters: { productionOwner: 'src/renderer/src/components/SourceSearchPreview.tsx' },
} satisfies Meta<typeof SourceSearchPreview>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Ready: Story = {
  parameters: {
    briefHandlers: {
      sourceSearchPreviewEnabled: () => true,
      sourceSearch: ({ mode }) => ({
        hits: [],
        modeRequested: mode ?? 'lexical',
        modeUsed: 'lexical',
        indexing: false,
      }),
      sourceSearchRebuild: () => ({ accounts: [], indexing: false, semantic: 'disabled' }),
      cancelSourceSearch: () => undefined,
    } satisfies PreviewHandlers,
  },
};
