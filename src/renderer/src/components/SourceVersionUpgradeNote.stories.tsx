import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceVersionUpgradeNote } from './SourceVersionUpgradeNote';

const meta = {
  title: 'Components/Source upgrade notice',
  component: SourceVersionUpgradeNote,
  parameters: {
    productionOwner: 'src/renderer/src/components/SourceVersionUpgradeNote.tsx',
    briefHandlers: {
      sourceVersionBackfillStatus: () => ({ complete: false, phase: 'records', examined: 240, skipped: 0 }),
    },
  },
} satisfies Meta<typeof SourceVersionUpgradeNote>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Updating: Story = {};
export const SkippedItems: Story = {
  parameters: {
    briefHandlers: {
      sourceVersionBackfillStatus: () => ({ complete: true, phase: null, examined: 240, skipped: 2 }),
    },
  },
};
