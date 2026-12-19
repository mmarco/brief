import type { Meta } from '@storybook/react-vite';
import type { ConnectorState } from '../../../../shared/web/types';
import { BrandPage } from './BrandPage';
import { useSettingsActions } from '../../lib/useSettingsActions';
import { brandViews } from '../../lib/settingsBrands';
export default { title: 'Components/settings/BrandPage' } satisfies Meta;

function Brand({ id }: { id: string }): JSX.Element {
  const actions = useSettingsActions();
  const brand = brandViews(actions.statuses).find((b) => b.id === id)!;
  return <BrandPage brand={brand} actions={actions} />;
}

export const GoogleAccount = {
  render: function GoogleAccount() {
    return <Brand id="google" />;
  },
};

/** The browser session (add-browser-session-sources): one Google account in each account state, and the notice. */
const googleStates: ConnectorState[] = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'].map((id) => ({
  id,
  status: 'connected',
  accounts: [
    { id: `${id}-1`, key: 'alex@example.test', label: 'alex@example.test', count: 120, state: 'connected' },
    { id: `${id}-2`, key: 'sam@example.test', label: 'sam@example.test', count: 40, state: 'sign-in-needed' },
    { id: `${id}-3`, key: 'kim@example.test', label: 'kim@example.test', count: 12, state: 'sign-in-again' },
    { id: `${id}-4`, key: 'lee@example.test', label: 'lee@example.test', count: 7, state: 'needs-update' },
    // A connected account whose first walk is still open, also between its runs.
    { id: `${id}-5`, key: 'max@example.test', label: 'max@example.test', count: 3, state: 'importing' },
  ],
}));
export const BrowserSessionGoogleStates = {
  render: function BrowserSessionGoogleStates() {
    return <Brand id="google" />;
  },
  parameters: { briefHandlers: { listConnectorStatus: () => googleStates } },
};

/** Microsoft accounts show independent Outlook Mail and Teams rows. */
export const MicrosoftAccountGroup = {
  render: function MicrosoftAccountGroup() {
    return <Brand id="microsoft" />;
  },
  parameters: {
    briefHandlers: {
      getTeamsSourceStates: () => [
        {
          accountKey: 'tenant:alex@example.test',
          state: 'importing',
          enabled: true,
          generation: 1,
          lastSuccessAt: null,
          errorCode: null,
          conversationCount: 2,
          messageCount: 18,
        },
      ],
      listConnectorStatus: () => [
        {
          id: 'outlook-mail',
          status: 'connected',
          accounts: [
            {
              id: 'work-1',
              key: 'tenant:alex@example.test',
              label: 'alex@example.test',
              count: 30,
              state: 'connected',
              microsoft: { accountType: 'work', tenantDomain: 'example.test' },
            },
            {
              id: 'personal-2',
              key: 'personal:sam@outlook.test',
              label: 'sam@outlook.test',
              count: 12,
              state: 'sign-in-needed',
              microsoft: { accountType: 'personal', tenantDomain: null },
            },
          ],
        } satisfies ConnectorState,
      ],
    },
  },
};

/** D7: a WhatsApp number and a Slack workspace whose web app changed offer Check again next to Disconnect. */
const whatsappNeedsUpdate: ConnectorState[] = [
  {
    id: 'whatsapp',
    status: 'connected',
    accounts: [{ id: 'wa-1', key: 'whatsapp:+15550001', label: '+1 555 0001', count: 15, state: 'needs-update' }],
  },
];
export const BrowserSessionWhatsappNeedsUpdate = {
  render: function BrowserSessionWhatsappNeedsUpdate() {
    return <Brand id="whatsapp" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => whatsappNeedsUpdate,
      getWhatsappHistory: () => ({}),
      checkBrowserAccount: () => 'needs-update',
    },
  },
};
const slackNeedsUpdate: ConnectorState[] = [
  {
    id: 'slack',
    status: 'connected',
    accounts: [{ id: 'sl-1', key: 'slack:T1:U1', label: 'Example team', count: 7, state: 'needs-update' }],
  },
];
export const BrowserSessionSlackNeedsUpdate = {
  render: function BrowserSessionSlackNeedsUpdate() {
    return <Brand id="slack" />;
  },
  parameters: {
    briefHandlers: { listConnectorStatus: () => slackNeedsUpdate, checkBrowserAccount: () => 'needs-update' },
  },
};

/** A retained Drive entry can reconnect. The account menu owns disconnect. */
const driveOff: ConnectorState[] = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'].map((id) => ({
  id,
  status: 'connected',
  accounts: [
    { id: `${id}-1`, key: 'alex@example.test', label: 'alex@example.test', count: 120, state: 'connected' },
    {
      id: `${id}-2`,
      key: 'sam@example.test',
      label: 'sam@example.test',
      count: 40,
      state: id === 'google-drive' ? 'paused' : 'connected',
    },
  ],
}));
export const BrowserSessionGoogleDriveChoice = {
  render: function BrowserSessionGoogleDriveChoice() {
    return <Brand id="google" />;
  },
  parameters: { briefHandlers: { listConnectorStatus: () => driveOff } },
};

const one = (id: string, key: string, state: 'sign-in-needed' | 'connected'): ConnectorState[] => [
  { id, status: 'connected', accounts: [{ id: `${id}-1`, key, label: key, count: 30, state }] },
];
export const BrowserSessionWhatsappLimits = {
  render: function BrowserSessionWhatsappLimits() {
    return <Brand id="whatsapp" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => one('whatsapp', 'whatsapp:+15550100', 'connected'),
      getWhatsappHistory: () => ({ 'whatsapp-1': { chats: 5, reached: 3, exhausted: 0, pending: 1, unanswered: 1 } }),
    },
  },
};
export const BrowserSessionSlackSignInNeeded = {
  render: function BrowserSessionSlackSignInNeeded() {
    return <Brand id="slack" />;
  },
  parameters: { briefHandlers: { listConnectorStatus: () => one('slack', 'slack:T0001:U0001', 'sign-in-needed') } },
};
export const BrowserSessionMicrosoftSignInNeeded = {
  render: function BrowserSessionMicrosoftSignInNeeded() {
    return <Brand id="microsoft" />;
  },
  parameters: {
    briefHandlers: { listConnectorStatus: () => one('outlook-mail', 'tenant:alex@example.test', 'sign-in-needed') },
  },
};
export const BrowserSessionApple = {
  render: function BrowserSessionApple() {
    return <Brand id="apple" />;
  },
  parameters: { briefHandlers: { listConnectorStatus: () => one('apple-mail', 'alex@icloud.example', 'connected') } },
};

/** The selected Microsoft account shows the launch status while Chrome starts. */
export const MicrosoftReconnectLaunching = {
  render: function MicrosoftReconnectLaunching() {
    return <Brand id="microsoft" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => one('outlook-mail', 'tenant:alex@example.test', 'sign-in-needed'),
      browserSignInProgress: () => [
        {
          provider: 'microsoft',
          source: 'outlook-mail',
          mode: 'reconnect',
          accountKey: 'tenant:alex@example.test',
          phase: 'opening',
          results: null,
        },
      ],
    },
  },
};

/** The connect block while Chrome is open for a Microsoft sign-in, after the account blocks (clarify-source-connection-settings). */
export const MicrosoftSignInOpen = {
  render: function MicrosoftSignInOpen() {
    return <Brand id="microsoft" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => one('outlook-mail', 'tenant:alex@example.test', 'connected'),
      browserSignInProgress: () => [
        {
          provider: 'microsoft',
          source: 'outlook-mail',
          mode: 'connect',
          accountKey: null,
          phase: 'open',
          results: null,
        },
      ],
    },
  },
};

/** A Slack workspace whose sign-in ended, and a Connect that ended with no workspace signed in. */
export const SlackSignInFailed = {
  render: function SlackSignInFailed() {
    return <Brand id="slack" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => one('slack', 'slack:T0001:U0001', 'sign-in-needed'),
      browserSignInProgress: () => [
        {
          provider: 'slack',
          source: 'slack',
          mode: 'connect',
          accountKey: null,
          phase: 'done',
          results: [{ accountKey: null, label: null, outcome: 'nobody-signed-in' }],
        },
      ],
    },
  },
};

/** A replaced vault gives one explanation beside its existing Reimport action. */
export const ObsidianReplacedVault = {
  render: function ObsidianReplacedVault() {
    return <Brand id="obsidian" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => [
        {
          id: 'obsidian',
          status: 'connected',
          accounts: [
            {
              id: 'vault-1',
              key: 'obsidian:/fictional',
              label: 'Project notes',
              count: 12,
              state: 'replaced',
              message: "A different folder is now at this vault's path. Choose Reimport to read it.",
            },
          ],
        } satisfies ConnectorState,
      ],
    },
  },
};

/** A connected Slack workspace uses the same import-window buttons as a new connection. */
export const SlackImportWindow = {
  render: function SlackImportWindow() {
    return <Brand id="slack" />;
  },
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => [
        {
          id: 'slack',
          status: 'connected',
          accounts: [
            {
              id: 'slack-1',
              key: 'slack:T0001:U0001',
              label: 'Northwind',
              count: 40,
              state: 'connected',
              slack: { pausedUntil: null, needsSelection: false, windowDays: 180, reclaim: null },
            },
          ],
        } satisfies ConnectorState,
      ],
    },
  },
};

function pausedReader(source: 'gmail' | 'obsidian') {
  return {
    accountId: source + '-1',
    source,
    label: source === 'gmail' ? 'alex@example.test' : 'Project notes',
    enabled: true,
    status: 'waiting-to-retry',
    errorCode: 'source-needs-update',
    lastAttemptAt: Date.now(),
    lastSuccessAt: Date.now() - 3600000,
    nextEligibleAt: Date.now() + 600000,
    filePending: 0,
    fileFailed: 0,
    projectionPending: 0,
    projectionFailed: 0,
  } satisfies import('../../../../shared/web/sourceSyncStatus').SourceSyncSnapshot;
}

export const GoogleWithPausedGmail = {
  render: GoogleAccount.render,
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => googleStates.map((state) => ({ ...state, accounts: state.accounts!.slice(0, 1) })),
      listSourceSyncStatus: () => [pausedReader('gmail')],
    },
  },
};

export const ObsidianReaderRecovery = {
  render: () => <Brand id="obsidian" />,
  parameters: {
    briefHandlers: {
      listConnectorStatus: () => one('obsidian', 'Project notes', 'connected'),
      listSourceSyncStatus: () => [pausedReader('obsidian')],
    },
  },
};

export const GoogleCheckingConnection = {
  render: GoogleAccount.render,
  parameters: {
    briefHandlers: {
      listConnectorStatus: () =>
        googleStates.map((state) => ({
          ...state,
          accounts: state.accounts!.slice(0, 1).map((account) => ({ ...account, verification: 'checking' })),
        })),
      listSourceSyncStatus: () => [
        {
          ...pausedReader('gmail'),
          errorCode: 'source-check-failed',
          connection: {
            groupId: 'google',
            generation: '1',
            phase: 'checking',
            verifiedAt: null,
            retryAt: null,
            access: 'pending',
          },
        },
      ],
    },
  },
};
