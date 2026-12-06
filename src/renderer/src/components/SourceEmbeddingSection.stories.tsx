import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceEmbeddingSection } from './SourceEmbeddingSection';

const meta = {
  title: 'Components/Search index settings',
  component: SourceEmbeddingSection,
  parameters: { productionOwner: 'src/renderer/src/components/SourceEmbeddingSection.tsx' },
} satisfies Meta<typeof SourceEmbeddingSection>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Default: Story = {};
