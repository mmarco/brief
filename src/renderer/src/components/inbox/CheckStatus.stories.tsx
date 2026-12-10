import type { Meta } from '@storybook/react-vite';
import { CheckStatus } from './CheckStatus';
import { sourceHandlers } from '../../../preview/data/sources';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus';
export default { title: 'Components/Inbox/Check status', component: CheckStatus } satisfies Meta<typeof CheckStatus>;
export const Current = {
  loaders: [async () => ({ rows: await sourceHandlers.listSourceSyncStatus!() })],
  render: (_: unknown, { loaded }: { loaded: { rows: SourceSyncSnapshot[] } }) => (
    <CheckStatus
      rows={loaded.rows}
      accounts={['preview-gmail']}
      stale={false}
      choiceLabel="Work email"
      narrowedLabel={null}
      onRefresh={() => {}}
    >
      {({ status }) => status('preview-gmail')}
    </CheckStatus>
  ),
};
export const RepairSignIns = {
  loaders: [async () => ({ rows: await sourceHandlers.listSourceSyncStatus!() })],
  render: (_: unknown, { loaded }: { loaded: { rows: SourceSyncSnapshot[] } }) => (
    <CheckStatus
      rows={loaded.rows}
      accounts={['preview-gmail']}
      stale={false}
      choiceLabel="Work email"
      narrowedLabel={null}
      onRefresh={() => {}}
      repair={{
        candidates: [
          {
            account: { provider: 'google', accountKey: 'ada@example.com' },
            label: 'ada@example.com',
            state: 'sign-in-needed',
          },
        ],
        progress: null,
        onStart: () => {},
      }}
    >
      {({ status }) => status('preview-gmail')}
    </CheckStatus>
  ),
};
