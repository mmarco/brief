import type { Meta, StoryObj } from '@storybook/react-vite';
import { RECORDS } from '../../../preview/data/records';
import { RowBadges } from './RowBadges';

const record = RECORDS.find((row) => row.source === 'gmail');
if (!record) throw new Error('The row badges need a fictional Gmail record.');

const meta = { title: 'Components/Content/Row Badges', component: RowBadges } satisfies Meta<typeof RowBadges>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Work: Story = { args: { row: record } };
export const SentAndDeleted: Story = {
  args: {
    row: {
      ...record,
      direction: 'outgoing',
      sourceStatus: {
        state: 'deleted-at-source',
        epoch: 1,
        reason: 'source-deleted',
        sourceDeletedAt: Date.now(),
        observedAt: Date.now(),
      },
    },
  },
};
