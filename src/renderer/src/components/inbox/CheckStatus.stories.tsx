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
export const DelayedSync = {
  ...Current,
  parameters: { briefHandlers: { checkConnections: () => undefined } },
  loaders: [
    async () => ({
      rows: (await sourceHandlers.listSourceSyncStatus!()).map((row) => ({
        ...row,
        status: 'waiting-to-retry',
        errorCode: 'source-check-failed',
        nextEligibleAt: Date.now() + 45000,
        connection: {
          groupId: row.accountId,
          generation: '1',
          phase: 'verified',
          verifiedAt: Date.now(),
          retryAt: null,
          access: 'available',
        },
      })),
    }),
  ],
};
export const WhatsappIncompleteHistory = {
  loaders: Current.loaders,
  parameters: {
    briefHandlers: {
      getWhatsappHistory: () => ({
        'preview-whatsapp': { chats: 4, reached: 2, exhausted: 0, pending: 1, unanswered: 1 },
      }),
    },
  },
  render: (_: unknown, { loaded }: { loaded: { rows: SourceSyncSnapshot[] } }) => (
    <CheckStatus
      rows={[{ ...loaded.rows[0]!, source: 'whatsapp', accountId: 'preview-whatsapp', enabled: true, status: 'idle' }]}
      accounts={['preview-whatsapp']}
      stale={false}
      choiceLabel="WhatsApp"
      narrowedLabel={null}
      onRefresh={() => {}}
    >
      {({ status }) => status('preview-whatsapp')}
    </CheckStatus>
  ),
};
