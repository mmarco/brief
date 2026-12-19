import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/imessageBackfill.js';
import { slackSignInFailure } from '../../../../shared/web/slack.js';
import { brief } from '../brief.js';
import { ipcErrorText } from '../ipcErrorText.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';

export function useSlackActions(state: SettingsState) {
  const [slackBackfillDays, setSlackBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const [slackPicker, setSlackPicker] = useState<{ accountId: string; workspace: string } | null>(null);
  const [slackFreeSpace, setSlackFreeSpace] = useState<{
    accountId: string;
    workspace: string;
    reclaim: { files: number; bytes: number };
  } | null>(null);
  const [slackFreeing, setSlackFreeing] = useState(false);
  const [slackNotice, setSlackNotice] = useState<string | null>(null);
  const { setError } = state;

  // A sign-in in the visible browser window (add-browser-session-sources D3): the picker opens on `done`, before any
  // history is read (spec: Successful sign-in), and a failure says why.
  useEffect(
    () =>
      brief().onSlackSignIn?.((event) => {
        if (event.state === 'done' && event.accountId)
          setSlackPicker({ accountId: event.accountId, workspace: event.workspace ?? 'this workspace' });
        else if (event.state === 'failed') setError(slackSignInFailure(event));
      }),
    [setError],
  );

  /** Add Slack workspace, or Sign in again on `accountKey`: the sign-in opens in the visible browser window. */
  const connectSlack = useCallback(
    async (accountKey?: string) => {
      setSlackNotice(null);
      await runConnect(state, 'slack', () =>
        accountKey !== undefined
          ? state.connectBrowserSource('slack', { accountKey })
          : state.connectBrowserSource('slack', { backfillDays: slackBackfillDays }),
      );
    },
    [state, slackBackfillDays],
  );
  const onSlackWindow = useCallback(
    async (accountId: string, days: number) => {
      state.setError(null);
      try {
        const result = await brief().setSlackWindow(accountId, days);
        if (result.status === 'error' && result.error) state.setError(result.error);
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      }
    },
    [state],
  );
  const onSlackFreeSpaceConfirm = useCallback(async () => {
    if (!slackFreeSpace || slackFreeing) return;
    setSlackFreeing(true);
    state.setError(null);
    try {
      const freed = await brief().freeSlackFiles(slackFreeSpace.accountId);
      setSlackNotice(
        freed.files
          ? `Deleted ${freed.files.toLocaleString()} file ${freed.files === 1 ? 'copy' : 'copies'} from ${slackFreeSpace.workspace}. Choose Download on a message to get its file again.`
          : `No file copies needed deleting in ${slackFreeSpace.workspace}.`,
      );
      setSlackFreeSpace(null);
      await state.refresh();
    } catch (err) {
      state.setError(ipcErrorText(err));
    } finally {
      setSlackFreeing(false);
    }
  }, [state, slackFreeSpace, slackFreeing]);

  return {
    slackBackfillDays,
    setSlackBackfillDays,
    slackPicker,
    setSlackPicker,
    slackFreeSpace,
    setSlackFreeSpace,
    slackFreeing,
    slackNotice,
    connectSlack,
    onSlackWindow,
    onSlackFreeSpaceConfirm,
  };
}
