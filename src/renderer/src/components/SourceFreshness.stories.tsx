import type { Meta, StoryObj } from '@storybook/react-vite';
import { SourceFreshness } from './SourceFreshness';

const now = Date.UTC(2026, 11, 4, 12);
const row = {
  accountId: 'fictional-gmail',
  source: 'gmail' as const,
  label: 'Alex’s Gmail',
  enabled: true,
  status: 'checking' as const,
  lastAttemptAt: now - 1_000,
  lastSuccessAt: now - 120_000,
  nextEligibleAt: null,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
};
const meta = {
  title: 'Components/Source freshness',
  component: SourceFreshness,
  args: { rows: [row], now },
  parameters: { productionOwner: 'src/renderer/src/components/SourceFreshness.tsx' },
} satisfies Meta<typeof SourceFreshness>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Checking: Story = {};
export const Stale: Story = {
  args: { stale: true, rows: [{ ...row, status: 'waiting-to-retry', lastAttemptAt: now - 3_600_000, filePending: 2 }] },
};
export const NeedsPermission: Story = { args: { rows: [{ ...row, status: 'permission-required' }] } };
export const SyncDelayed: Story = {
  args: {
    rows: [
      {
        ...row,
        status: 'waiting-to-retry',
        errorCode: 'source-check-failed',
        nextEligibleAt: now + 45000,
        connection: {
          groupId: 'a',
          generation: '1',
          phase: 'verified',
          verifiedAt: now,
          retryAt: null,
          access: 'available',
        },
      },
    ],
  },
};
