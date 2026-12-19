import type { Meta, StoryObj } from '@storybook/react-vite';
import { AppContent } from '../App';
import type { ConnectorState, SetupState } from '../../../shared/web/types';
import type { BrowserSignInProgress } from '../../../shared/web/browserSession';

const meta = { title: 'Screens/Setup', component: AppContent } satisfies Meta<typeof AppContent>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Mac: Story = { parameters: { briefRoute: '/setup' } };

/** The sources of the browser-session walk (add-browser-session-sources 12.2), in the walk's order. */
const WALK = [
  { brand: 'google', sources: ['gmail', 'google-calendar', 'google-contacts', 'google-drive'] },
  { brand: 'microsoft', sources: ['outlook-mail'] },
  { brand: 'slack', sources: ['slack'] },
  { brand: 'whatsapp', sources: ['whatsapp'] },
  { brand: 'apple', sources: ['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'] },
] as const;
type WalkBrand = (typeof WALK)[number]['brand'];

/**
 * A first-run Setup at the connect walk, with the brands before `current` connected. The current step shows Settings'
 * connect block (clarify-source-connection-settings task 6.1). `progress`: the sign-in progress that main reports.
 */
function walkHandlers(
  current: WalkBrand,
  progress: readonly BrowserSignInProgress[] = [],
): Record<string, () => unknown> {
  const at = WALK.findIndex((step) => step.brand === current);
  const checked = WALK.flatMap((step) => step.sources);
  const statuses: ConnectorState[] = WALK.flatMap((step, i) =>
    step.sources.map((id): ConnectorState =>
      i < at
        ? {
            id,
            status: 'connected',
            accounts: [
              { id: `${id}-1`, key: 'ada@example.com', label: 'ada@example.com', count: 0, state: 'connected' },
            ],
          }
        : { id, status: 'not-connected' },
    ),
  );
  const setup: SetupState = {
    status: 'pending',
    checked: [...checked],
    importWindow: 180,
    updatedAt: 1,
    startedFrom: 'first-run',
  };
  // A connected WhatsApp account reads its history state.
  return {
    getSetup: () => setup,
    listConnectorStatus: () => statuses,
    getWhatsappHistory: () => ({}),
    browserSignInProgress: () => progress,
  };
}

/** Google: the connect block with the Google Drive disclosure, then Connect. */
export const BrowserSignInGoogle: Story = {
  parameters: { briefRoute: '/setup', briefHandlers: walkHandlers('google') },
};
/** Google while Chrome is open: the block tells the user to sign in and close the window, and offers Cancel. */
export const BrowserSignInGoogleOpen: Story = {
  parameters: {
    briefRoute: '/setup',
    briefHandlers: walkHandlers('google', [
      { provider: 'google', source: 'gmail', mode: 'connect', accountKey: null, phase: 'open', results: null },
    ]),
  },
};
export const BrowserSignInMicrosoft: Story = {
  parameters: { briefRoute: '/setup', briefHandlers: walkHandlers('microsoft') },
};
/** Slack: "What to know" states the import's read and presence effect. */
export const BrowserSignInSlack: Story = {
  parameters: { briefRoute: '/setup', briefHandlers: walkHandlers('slack') },
};
/** WhatsApp: Link a WhatsApp number; "What to know" states the effect and the limit of 1 number. */
export const BrowserSignInWhatsapp: Story = {
  parameters: { briefRoute: '/setup', briefHandlers: walkHandlers('whatsapp') },
};
/** Apple: 1 Apple Account step for the 4 iCloud sources, with no Full Disk Access step. */
export const BrowserSignInApple: Story = {
  parameters: { briefRoute: '/setup', briefHandlers: walkHandlers('apple') },
};

export const MicrosoftWorkAccount: Story = {
  parameters: {
    briefRoute: '/setup',
    briefHandlers: {
      getSetup: () => null,
      listConnectorStatus: (): ConnectorState[] => [
        {
          id: 'outlook-mail',
          status: 'connected',
          accounts: [
            {
              id: 'work',
              key: 'north',
              label: 'alex@example.org',
              count: 14,
              state: 'connected',
              microsoft: { accountType: 'work', tenantDomain: 'example.org' },
            },
          ],
        },
      ],
      getTeamsSourceStates: () => [
        {
          accountKey: 'north',
          state: 'off',
          enabled: false,
          generation: 0,
          lastSuccessAt: null,
          errorCode: null,
          conversationCount: 2,
          messageCount: 0,
          selectedCount: 0,
          completeCount: 0,
          historyReady: false,
        },
      ],
      getTeamsImportSettings: () => ({ selected: [], windowDays: 180 }),
      readTeamsView: () => ({
        accounts: [{ key: 'north', address: 'alex@example.org' }],
        conversations: [
          { id: 'design', name: 'Design', kind: 'channel' },
          { id: 'chat', name: 'Mina Torres', kind: 'direct' },
        ],
        messages: [],
        more: false,
        older: false,
      }),
    },
  },
};
