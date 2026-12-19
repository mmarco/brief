import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ConnectionEvidence, SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { ConnectionChecks } from './ConnectionChecks';
function snapshot(phase: ConnectionEvidence['phase'], i: number): SourceSyncSnapshot {
  const id = 'fixture-' + i;
  return {
    source: 'slack',
    accountId: id,
    enabled: true,
    label: null,
    status: 'idle',
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextEligibleAt: null,
    errorCode: null,
    filePending: 0,
    fileFailed: 0,
    projectionPending: 0,
    projectionFailed: 0,
    connection: { groupId: id, generation: '1', phase, verifiedAt: null, retryAt: null, access: 'pending' },
  };
}
const meta = {
  title: 'Components/Settings/Connection checks',
  component: ConnectionChecks,
  args: { stale: false, rows: [] },
  parameters: { briefHandlers: { checkConnections: () => undefined } },
} satisfies Meta<typeof ConnectionChecks>;
export default meta;
type Story = StoryObj<typeof ConnectionChecks>;
const confirmed = Array.from({ length: 4 }, (_, i) => snapshot('verified', i));
export const Checking: Story = { args: { rows: [...confirmed, snapshot('checking', 4), snapshot('checking', 5)] } };
export const Connected: Story = { args: { rows: [...confirmed, snapshot('verified', 4), snapshot('verified', 5)] } };
export const AutomaticRetry: Story = { args: { rows: [...confirmed, snapshot('waiting', 4)] } };
export const BrowserWait: Story = {
  args: {
    rows: [
      ...confirmed,
      {
        ...snapshot('waiting', 4),
        connection: { ...snapshot('waiting', 4).connection!, waitReason: 'busy', retryAt: Date.now() + 15000 },
      },
    ],
  },
};
export const ActionNeeded: Story = { args: { rows: [...confirmed, snapshot('sign-in-needed', 4)] } };
export const Offline: Story = { args: { rows: [snapshot('offline', 0)] } };
export const Stale: Story = { args: { rows: confirmed, stale: true } };
