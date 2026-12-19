import type { Meta } from '@storybook/react-vite';
import type { TeamsSourceState } from '../../../../shared/web/teamsSource';
import { TeamsSourceRow } from './TeamsSourceRow';

const key = 'tenant:ada@contoso.test';
const settings = { windowDays: 365, selected: ['chat-1', 'channel-1'] };
const actions = {
  getTeamsImportSettings: async () => settings,
  setTeamsImportWindow: async (_key: string, days: number) => ({ ...settings, windowDays: days }),
  setTeamsImportChoice: async (_key: string, id: string, selected: boolean) => ({
    ...settings,
    selected: selected ? [...settings.selected, id] : settings.selected.filter((item) => item !== id),
  }),
  connectTeams: async () => {},
  pauseTeams: async () => {},
  disconnectTeams: async () => {},
};
const source = (state: TeamsSourceState['state']): TeamsSourceState => ({
  accountKey: key,
  state,
  enabled: state === 'importing' || state === 'connected' || state === 'interrupted' || state === 'reconnect-needed',
  generation: 3,
  lastSuccessAt: state === 'connected' ? Date.now() : null,
  errorCode: state === 'interrupted' ? 'teams-import-stopped' : null,
  conversationCount: 2,
  messageCount: 32,
  selectedCount: 2,
  completeCount: 2,
  historyReady: true,
});

export default { title: 'Components/settings/TeamsSourceRow' } satisfies Meta;
export const DefaultOff = {
  render: () => (
    <TeamsSourceRow accountKey={key} accountType="work" source={undefined} actions={actions} disabled={false} />
  ),
};
export const WaitingForSafeHistory = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{ ...source('off'), historyReady: false }}
      actions={actions}
      disabled={false}
    />
  ),
};
export const Importing = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={source('importing')}
      actions={actions}
      disabled={false}
    />
  ),
};
export const ImportingSavedCoverage = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{ ...source('importing'), selectedCount: 421, completeCount: 143, messageCount: 900 }}
      actions={actions}
      disabled={false}
    />
  ),
};
export const Paused = {
  render: () => (
    <TeamsSourceRow accountKey={key} accountType="work" source={source('paused')} actions={actions} disabled={false} />
  ),
};
export const ReconnectNeeded = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={source('reconnect-needed')}
      actions={actions}
      disabled={false}
    />
  ),
};
export const Kept = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={source('disconnected-retained')}
      actions={actions}
      disabled={false}
    />
  ),
};
export const PersonalAccount = {
  render: () => (
    <TeamsSourceRow accountKey={key} accountType="personal" source={undefined} actions={actions} disabled={false} />
  ),
};

export const BrowserCatalog = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{ ...source('off'), browserCatalog: true, historyReady: true, selectedCount: 0 }}
      actions={actions}
      disabled={false}
    />
  ),
};

export const Connected = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={source('connected')}
      actions={actions}
      disabled={false}
    />
  ),
};

/** 12 of 40 selected conversations have not reached the start of the import window. */
export const PartialHistory = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{
        ...source('interrupted'),
        browserCatalog: true,
        historyReady: true,
        errorCode: 'teams-partial',
        selectedCount: 40,
        completeCount: 28,
      }}
      actions={actions}
      disabled={false}
    />
  ),
};
export const ScheduledHistoryCheck = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{
        ...source('interrupted'),
        errorCode: 'teams-waiting',
        selectedCount: 40,
        completeCount: 28,
        nextCheckAt: Date.now() + 300000,
      }}
      actions={actions}
      disabled={false}
    />
  ),
};

export const InterruptedWithScheduledCheck = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{
        ...source('interrupted'),
        browserCatalog: true,
        historyReady: true,
        errorCode: 'teams-history-interrupted',
        selectedCount: 40,
        completeCount: 40,
        nextCheckAt: Date.now() + 300000,
      }}
      actions={actions}
      disabled={false}
    />
  ),
};

/** The unread-position check has not passed: Brief saves only what Teams has already loaded. */
export const HistoryNotVerified = {
  render: () => (
    <TeamsSourceRow
      accountKey={key}
      accountType="work"
      source={{
        ...source('interrupted'),
        browserCatalog: true,
        historyReady: true,
        errorCode: 'teams-read-safety-unverified',
        selectedCount: 40,
        completeCount: 0,
      }}
      actions={actions}
      disabled={false}
    />
  ),
};
