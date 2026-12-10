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

/** 2 Microsoft accounts start expanded and report the account count when collapsed. */
export const MicrosoftAccountGroup = {
  render: function MicrosoftAccountGroup() {
    return <Brand id="microsoft" />;
  },
  parameters: {
    briefHandlers: {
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
            },
            {
              id: 'work-2',
              key: 'tenant:sam@example.test',
              label: 'sam@example.test',
              count: 12,
              state: 'sign-in-needed',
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

/** D13: Disconnect Drive on the Drive entry of a connected account, and Connect on a Drive off by the user's choice. */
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
      getWhatsappHistory: () => ({}),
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
