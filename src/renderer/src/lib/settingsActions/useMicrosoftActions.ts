import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/backfillWindow.js';
import type { TeamsSourceState } from '../../../../shared/web/teamsSource.js';
import { brief } from '../brief.js';
import { ipcErrorText } from '../ipcErrorText.js';
import { useBrowserSignInTakeover } from '../browserSignInTakeoverContext.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';

export function useMicrosoftActions(state: SettingsState) {
  const signIn = useBrowserSignInTakeover();
  const [outlookBackfillDays, setOutlookBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const [teamsStates, setTeamsStates] = useState<TeamsSourceState[]>([]);
  const refreshTeams = useCallback(async () => {
    try {
      const rows = await brief().getTeamsSourceStates();
      setTeamsStates(Array.isArray(rows) ? rows : []);
    } catch {
      setTeamsStates([]);
    }
  }, []);
  useEffect(() => {
    void refreshTeams();
  }, [refreshTeams, state.statuses]);
  const teamsAction = useCallback(
    async (work: () => Promise<unknown>) => {
      state.setBusy(true);
      state.setError(null);
      try {
        await work();
        await Promise.all([refreshTeams(), state.refresh()]);
      } catch (error) {
        state.setError(ipcErrorText(error));
      } finally {
        state.setBusy(false);
      }
    },
    [refreshTeams, state],
  );
  const connectTeams = useCallback(
    (key: string) =>
      teamsAction(() => {
        if (signIn && teamsStates.find(({ accountKey }) => accountKey === key)?.browserSignInNeeded) {
          return signIn.run({ mode: 'account', provider: 'microsoft' }, (requestId) =>
            brief().connectTeamsSource(key, requestId),
          );
        }
        return brief().connectTeamsSource(key);
      }),
    [signIn, teamsAction, teamsStates],
  );
  const pauseTeams = useCallback((key: string) => teamsAction(() => brief().pauseTeamsSource(key)), [teamsAction]);
  const disconnectTeams = useCallback(
    (key: string, retention: 'keep' | 'delete') => teamsAction(() => brief().disconnectTeamsSource(key, retention)),
    [teamsAction],
  );
  const connectOutlook = useCallback(
    async (accountKey?: string) => {
      await runConnect(state, 'outlook-mail', () =>
        accountKey !== undefined
          ? state.connectBrowserSource('outlook-mail', { accountKey })
          : state.connectBrowserSource('outlook-mail', { backfillDays: outlookBackfillDays }),
      );
    },
    [state, outlookBackfillDays],
  );
  const getTeamsImportSettings = useCallback((accountKey: string) => brief().getTeamsImportSettings(accountKey), []);
  const setTeamsImportWindow = useCallback(
    (accountKey: string, days: number) => brief().setTeamsImportWindow(accountKey, days),
    [],
  );
  const setTeamsImportChoice = useCallback(
    (accountKey: string, conversation: string, selected: boolean) =>
      brief().setTeamsImportChoice(accountKey, conversation, selected),
    [],
  );
  return {
    outlookBackfillDays,
    setOutlookBackfillDays,
    connectOutlook,
    teamsStates,
    refreshTeams,
    connectTeams,
    pauseTeams,
    disconnectTeams,
    getTeamsImportSettings,
    setTeamsImportWindow,
    setTeamsImportChoice,
  };
}
