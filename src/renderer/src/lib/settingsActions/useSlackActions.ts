import { useCallback, useState } from 'react';
import type { SlackSignInVia } from '../../components/slack/SlackSignInDialog.js';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/imessageBackfill.js';
import { brief } from '../brief.js';
import type { SettingsState } from './shared.js';

export interface SlackSignInRequest {
  accountKey?: string;
  workspace?: string;
  user?: string | undefined;
}

export function slackUserOf(accountKey: string): string | undefined {
  return /^slack:[A-Z0-9]+:([A-Z0-9]+)$/.exec(accountKey)?.[1];
}

export function useSlackActions(state: SettingsState) {
  const [slackBackfillDays, setSlackBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const [slackSignIn, setSlackSignIn] = useState<SlackSignInRequest | null>(null);
  const [slackPicker, setSlackPicker] = useState<{ accountId: string; workspace: string } | null>(null);
  const [slackFreeSpace, setSlackFreeSpace] = useState<{
    accountId: string;
    workspace: string;
    reclaim: { files: number; bytes: number };
  } | null>(null);
  const [slackFreeing, setSlackFreeing] = useState(false);
  const [slackNotice, setSlackNotice] = useState<string | null>(null);

  const connectSlack = useCallback(
    (accountKey?: string) => {
      const account =
        accountKey === undefined
          ? undefined
          : state.statuses.find((s) => s.id === 'slack')?.accounts?.find((a) => a.key === accountKey);
      setSlackNotice(null);
      setSlackSignIn(
        accountKey === undefined
          ? {}
          : { accountKey, workspace: account?.label ?? accountKey, user: slackUserOf(accountKey) },
      );
    },
    [state.statuses],
  );

  /** Main's pre-event refusal belongs to this dialog attempt and must reject. */
  const startSlackSignIn = useCallback(
    async (signInId: string, via?: SlackSignInVia): Promise<void> => {
      const accountKey = slackSignIn?.accountKey;
      state.setBusy(true);
      state.setConnectingId('slack');
      state.setError(null);
      try {
        const target =
          accountKey !== undefined ? { accountKey, signInId } : { backfillDays: slackBackfillDays, signInId };
        const result =
          via === undefined
            ? await brief().connectConnector('slack', target)
            : via === 'dev'
              ? await brief().slackSignInWithDevSession(target)
              : via === 'browser'
                ? await brief().slackSignInWithBrowser(target)
                : await brief().slackSignInWithSession({ ...target, ...via.session });
        if (result.status === 'error' && result.error) state.setError(result.error);
        await state.refresh();
      } catch (err) {
        void state.refresh();
        throw err;
      } finally {
        state.setConnectingId(null);
        state.setBusy(false);
      }
    },
    [state, slackSignIn, slackBackfillDays],
  );
  const onSlackWindow = useCallback(
    async (accountId: string, days: number) => {
      state.setError(null);
      try {
        const result = await brief().setSlackWindow(accountId, days);
        if (result.status === 'error' && result.error) state.setError(result.error);
        await state.refresh();
      } catch (err) {
        state.setError((err as Error).message);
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
      state.setError((err as Error).message);
    } finally {
      setSlackFreeing(false);
    }
  }, [state, slackFreeSpace, slackFreeing]);

  return {
    slackBackfillDays,
    setSlackBackfillDays,
    slackSignIn,
    setSlackSignIn,
    slackPicker,
    setSlackPicker,
    slackFreeSpace,
    setSlackFreeSpace,
    slackFreeing,
    slackNotice,
    connectSlack,
    startSlackSignIn,
    onSlackWindow,
    onSlackFreeSpaceConfirm,
  };
}
