/** Settings' public action shape; brand hooks own their requests and local UI state. */
import { useCallback } from 'react';
import { useAppearance } from './appearance.js';
import { useSettingsState } from './settingsActions/shared.js';
import { useGoogleActions, isGoogleRow } from './settingsActions/useGoogleActions.js';
import { useAppleActions, isAppleConnector } from './settingsActions/useAppleActions.js';
import { useWhatsappActions } from './settingsActions/useWhatsappActions.js';
import { useObsidianActions } from './settingsActions/useObsidianActions.js';
import { useSlackActions } from './settingsActions/useSlackActions.js';
import { useMicrosoftActions } from './settingsActions/useMicrosoftActions.js';
import { useAppActions } from './settingsActions/useAppActions.js';

export { isGoogleRow } from './settingsActions/useGoogleActions.js';
export { isRetentionSource } from './settingsActions/useAppActions.js';
export type { RetentionRequest } from './settingsActions/useAppActions.js';

export function useSettingsActions() {
  const appearance = useAppearance();
  const shared = useSettingsState();
  const google = useGoogleActions(shared);
  const apple = useAppleActions(shared);
  const whatsapp = useWhatsappActions(shared);
  const obsidian = useObsidianActions(shared);
  const slack = useSlackActions(shared);
  const microsoft = useMicrosoftActions(shared);
  const app = useAppActions(shared);
  const onConnect = useCallback(
    async (id: string, accountKey?: string, googlePermissions = false) => {
      console.log('[FDA] onConnect clicked for ' + id);
      if (isAppleConnector(id)) {
        await apple.connectApple(id, accountKey);
      } else if (id === 'slack') {
        await slack.connectSlack(accountKey);
      } else if (id === 'whatsapp') {
        await whatsapp.connectWhatsapp(accountKey);
      } else if (isGoogleRow(id)) {
        await google.connectGoogle(id, accountKey, googlePermissions);
      } else if (id === 'outlook-mail') {
        await microsoft.connectOutlook(accountKey);
      } else {
        shared.setError(`Unknown connector: ${id}`);
      }
    },
    [
      apple.connectApple,
      slack.connectSlack,
      whatsapp.connectWhatsapp,
      google.connectGoogle,
      microsoft.connectOutlook,
      shared.setError,
    ],
  );

  return {
    appearance,
    prefs: shared.prefs,
    setPrefs: shared.setPrefs,
    statusAvailability: shared.statusAvailability,
    historyAvailability: shared.historyAvailability,
    statuses: shared.statuses,
    syncStatuses: shared.syncStatuses,
    syncLoaded: shared.syncLoaded,
    syncStale: shared.syncStale,
    busy: shared.busy,
    disconnecting: shared.disconnecting,
    error: shared.error,
    setError: shared.setError,
    pendingFdaConnect: apple.pendingFdaConnect,
    appBundlePath: shared.appBundlePath,
    revokeUrls: shared.revokeUrls,
    fdaDetected: apple.fdaDetected,
    imessageBackfillDays: apple.imessageBackfillDays,
    setImessageBackfillDays: apple.setImessageBackfillDays,
    mailBackfillDays: apple.mailBackfillDays,
    setMailBackfillDays: apple.setMailBackfillDays,
    gmailBackfillDays: google.gmailBackfillDays,
    setGmailBackfillDays: google.setGmailBackfillDays,
    whatsappBackfillDays: whatsapp.whatsappBackfillDays,
    setWhatsappBackfillDays: whatsapp.setWhatsappBackfillDays,
    whatsappHistory: shared.whatsappHistory,
    slackBackfillDays: slack.slackBackfillDays,
    setSlackBackfillDays: slack.setSlackBackfillDays,
    slackPicker: slack.slackPicker,
    setSlackPicker: slack.setSlackPicker,
    onSlackWindow: slack.onSlackWindow,
    slackFreeSpace: slack.slackFreeSpace,
    setSlackFreeSpace: slack.setSlackFreeSpace,
    slackFreeing: slack.slackFreeing,
    onSlackFreeSpaceConfirm: slack.onSlackFreeSpaceConfirm,
    slackNotice: slack.slackNotice,
    outlookBackfillDays: microsoft.outlookBackfillDays,
    setOutlookBackfillDays: microsoft.setOutlookBackfillDays,
    getTeamsImportSettings: microsoft.getTeamsImportSettings,
    setTeamsImportWindow: microsoft.setTeamsImportWindow,
    setTeamsImportChoice: microsoft.setTeamsImportChoice,
    teamsStates: microsoft.teamsStates,
    refreshTeams: microsoft.refreshTeams,
    connectTeams: microsoft.connectTeams,
    pauseTeams: microsoft.pauseTeams,
    disconnectTeams: microsoft.disconnectTeams,
    connectingId: shared.connectingId,
    banner: shared.banner,
    retention: app.retention,
    setRetention: app.setRetention,
    retentionPending: app.retentionPending,
    refresh: shared.refresh,
    onConnect,
    obsidianNotice: obsidian.obsidianNotice,
    onObsidian: obsidian.onObsidian,
    onCancelConnect: app.onCancelConnect,
    onCancelFda: apple.onCancelFda,
    onOpenFdaSettings: apple.onOpenFdaSettings,
    onRestartForFda: apple.onRestartForFda,
    onRestartFromBanner: apple.onRestartFromBanner,
    onRetentionConfirm: app.onRetentionConfirm,
    onRetryRetention: app.onRetryRetention,
    onDisconnect: app.onDisconnect,
    onRevoke: app.onRevoke,
    checkingAccount: app.checkingAccount,
    onCheckBrowserAccount: app.onCheckBrowserAccount,
    signedInChoices: app.signedInChoices,
    signedInBusy: app.signedInBusy,
    onConnectSignedIn: app.onConnectSignedIn,
    onDismissSignedIn: app.onDismissSignedIn,
  };
}

export type SettingsActions = ReturnType<typeof useSettingsActions>;
