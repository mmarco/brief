/**
 * What a Microsoft account says about itself on its Outlook Mail row, and the
 * actions each state allows (add-microsoft-outlook-mail,
 * specs/settings-brand-accounts "The Microsoft page"). Pure, for tests.
 */
import type { ConnectorState } from '../../../shared/web/types.js';
import type { TeamsSourceState } from '../../../shared/web/teamsSource.js';
import { GOOGLE_ACCOUNT_STATE } from './googleAccountStates.js';

type MicrosoftAccount = NonNullable<ConnectorState['accounts']>[number];

/**
 * The Teams row reads its own source state, never Outlook's import state. It shows Connected only when every selected
 * conversation is complete for the import window; otherwise Partial history with the count that is not complete
 * (import-full-teams-history, design decision 6).
 */
export function teamsAccountAvailability(
  account: Pick<MicrosoftAccount, 'microsoft'>,
  source?: Pick<TeamsSourceState, 'state' | 'messageCount' | 'conversationCount' | 'errorCode' | 'lastSuccessAt'> &
    Partial<Pick<TeamsSourceState, 'selectedCount' | 'completeCount' | 'nextCheckAt'>>,
  now: number = Date.now(),
): {
  kind: 'off' | 'need' | 'on' | 'busy' | 'err';
  label: string;
  detail: string;
} {
  if (account.microsoft?.accountType !== 'work')
    return {
      kind: 'need',
      label: 'Requires a work account',
      detail: 'Teams is available only for a verified Microsoft work account.',
    };
  const count = source?.messageCount ?? 0;
  const imported =
    count === 1
      ? '1 message saved.'
      : count > 0
        ? `${count.toLocaleString()} messages saved.`
        : 'No messages saved yet.';
  const selected = source?.selectedCount ?? 0;
  const open = selected - Math.min(source?.completeCount ?? 0, selected);
  const coverage =
    selected > 0
      ? ` ${Math.min(source?.completeCount ?? 0, selected).toLocaleString()} of ${selected.toLocaleString()} conversations complete.`
      : '';
  const notComplete =
    open === 1
      ? `1 of ${selected.toLocaleString()} conversations is not complete.`
      : `${open.toLocaleString()} of ${selected.toLocaleString()} conversations are not complete.`;
  const nextCheck =
    source?.nextCheckAt && source.nextCheckAt > now
      ? ` Next check in ${Math.ceil((source.nextCheckAt - now) / 60000)} min.`
      : '';
  const partial = { kind: 'need', label: 'Partial history', detail: `${imported} ${notComplete}${nextCheck}` } as const;
  switch (source?.state) {
    case 'importing':
      return { kind: 'busy', label: 'Importing…', detail: imported + coverage };
    case 'connected':
      return source.selectedCount !== undefined && open > 0
        ? partial
        : { kind: 'on', label: 'Connected', detail: imported };
    case 'paused':
      return { kind: 'off', label: 'Paused', detail: imported };
    case 'interrupted':
      if (
        source.errorCode === 'teams-incomplete-page' ||
        source.errorCode === 'teams-partial' ||
        source.errorCode === 'teams-waiting'
      )
        return open > 0
          ? partial
          : {
              kind: 'need',
              label: 'Partial history',
              detail: imported + ' Brief could not verify the full import window.',
            };
      // No read-safety proof yet, or another Microsoft account of the shared browser profile uses Teams: the history
      // read stays off, and the cache pass saves what Teams has loaded.
      if (source.errorCode === 'teams-read-safety-unverified' || source.errorCode === 'teams-history-shared-profile')
        return {
          kind: 'need',
          label: 'Partial history',
          detail: `${imported} Brief reads only the messages that Teams has already loaded.`,
        };
      if (nextCheck) return { kind: 'need', label: 'Check interrupted', detail: imported + nextCheck };
      return { kind: 'err', label: 'Import stopped', detail: `${imported} Retry the import.` };
    case 'reconnect-needed':
      return { kind: 'need', label: 'Reconnect needed', detail: imported };
    case 'disconnected-retained':
      return { kind: 'off', label: 'Disconnected; data kept', detail: imported };
    default:
      return { kind: 'off', label: 'Not connected', detail: 'Choose a chat or channel, then connect Teams.' };
  }
}

export type MicrosoftAccountAction = 'cancel' | 'reimport' | 'reconnect' | 'connect' | 'delete';

export const MICROSOFT_ACCOUNT_STATE: Record<MicrosoftAccount['state'], string> = {
  ...GOOGLE_ACCOUNT_STATE,
  connected: 'Connected',
  importing: 'Importing…',
  'reconnect-needed': 'Reconnect needed',
  available: 'Signed in, not imported',
  paused: 'Paused',
  'disconnected-retained': 'Disconnected; imported data kept',
  'cleanup-pending': 'Deleting imported data…',
};

/**
 * The actions one Microsoft account's Outlook Mail row allows, in button
 * order, as Gmail's do: Cancel pauses a running import (the credential is
 * kept), and Delete needs imported data. Disconnect is the account's own
 * action, not a row's; a pending deletion retries through its
 * pending-operation Retry, so it has none here.
 */
export function microsoftAccountActions(
  account: Pick<MicrosoftAccount, 'id' | 'state' | 'count'>,
): MicrosoftAccountAction[] {
  switch (account.state) {
    case 'importing':
      return ['cancel', 'reimport'];
    case 'connected':
    case 'interrupted':
      return ['reimport'];
    case 'reconnect-needed':
    case 'sign-in-needed':
    case 'sign-in-again':
      return ['reconnect'];
    case 'available':
    case 'paused':
      return ['connect'];
    case 'disconnected-retained':
      return account.id && account.count > 0 ? ['connect', 'delete'] : ['connect'];
    default:
      return [];
  }
}

export function microsoftActionLabel(action: MicrosoftAccountAction): string {
  switch (action) {
    case 'cancel':
      return 'Cancel';
    case 'reimport':
      return 'Reimport';
    case 'reconnect':
      return 'Reconnect';
    case 'connect':
      return 'Connect';
    case 'delete':
      return 'Delete imported mail';
  }
}
