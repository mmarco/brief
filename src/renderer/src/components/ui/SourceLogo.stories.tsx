import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceLogo } from './SourceLogo';

const meta = {
  title: 'Shared controls/Source logo',
  component: SourceLogo,
  args: { source: 'gmail', showLabel: true, size: 24 },
  parameters: { productionOwner: 'src/renderer/src/components/ui/SourceLogo.tsx' },
} satisfies Meta<typeof SourceLogo>;
export default meta;
type Story = StoryObj<typeof meta>;
export const KnownSource: Story = {};
export const MissingArtwork: Story = {
  args: { showLabel: false },
  play: ({ canvasElement }) => {
    canvasElement.querySelector('img')?.dispatchEvent(new Event('error'));
  },
};
export const UnknownSource: Story = { args: { source: 'fictional-source' } };
