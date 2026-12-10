import { useCallback, useEffect, useState } from 'react';
import type { BrowserProvider, BrowserSignedInChoice } from '../../../../shared/web/browserSession.js';
import { useConnectorStatusChanged } from '../useConnectorStatusChanged.js';
import type { RetentionChoice, RetentionSource } from '../../components/DisconnectDialog.js';
import { BRAND_SOURCES } from '../../../../shared/web/sourceBrands.js';
import { brief } from '../brief.js';
import { ipcErrorText } from '../ipcErrorText.js';
import { connectorCopy } from '../connectorCopy.js';
import { inboxFilterCounts } from '../useInboxFilterCounts.js';
import { warmPages } from '../warmPages.js';
import type { SettingsState } from './shared.js';

export type RetentionRequest = {
  source: RetentionSource;
  mode: 'disconnect' | 'delete';
  key: number;
  accountId?: string;
  accountLabel?: string;
};

/** Drops the warm pages and Inbox counts and reads neither until the returned resume runs (D3). */
function pauseAccountReads(): () => void {
  const resumeWarm = warmPages.pause(),
    resumeCounts = inboxFilterCounts.pause();
  return () => {
    resumeWarm();
    resumeCounts();
  };
}

export function isRetentionSource(id: string): id is RetentionSource {
  return (BRAND_SOURCES as readonly string[]).includes(id);
}

export function useAppActions(state: SettingsState) {
  const [retention, setRetention] = useState<RetentionRequest | null>(null);
  const [retentionPending, setRetentionPending] = useState(false);
  /** The signed-in sessions that a Connect found and did not bind, for the user to choose (D3). */
  const [signedInChoices, setSignedInChoices] = useState<readonly BrowserSignedInChoice[]>([]);
  const [signedInBusy, setSignedInBusy] = useState(false);
  const loadSignedInChoices = useCallback(() => {
    void brief()
      .browserSignedInChoices()
      .then(setSignedInChoices)
      .catch(() => setSignedInChoices([]));
  }, []);
  useEffect(loadSignedInChoices, [loadSignedInChoices]);
  useConnectorStatusChanged(loadSignedInChoices);
  /** Connects the chosen sessions one after the other, with no window (`chooseSignedIn`). */
  const onConnectSignedIn = useCallback(
    async (source: string, accountKeys: readonly string[]) => {
      setSignedInBusy(true);
      try {
        for (const accountKey of accountKeys) {
          const result = await brief().connectConnector(source, { accountKey, chooseSignedIn: true });
          if (result.error) state.setError(result.error);
        }
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        setSignedInBusy(false);
        loadSignedInChoices();
      }
    },
    [state, loadSignedInChoices],
  );
  const onDismissSignedIn = useCallback(
    (provider: BrowserProvider) => void brief().dismissBrowserSignedInChoice(provider).finally(loadSignedInChoices),
    [loadSignedInChoices],
  );
  /** The source account whose Check again runs now (add-browser-session-sources D7). */
  const [checkingAccount, setCheckingAccount] = useState<string | null>(null);

  const onCheckBrowserAccount = useCallback(
    async (source: string, accountId: string) => {
      setCheckingAccount(accountId);
      try {
        await brief().checkBrowserAccount(source, accountId);
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        setCheckingAccount(null);
      }
    },
    [state],
  );

  const onCancelConnect = useCallback(
    async (id: string, accountId?: string) => {
      try {
        await brief().cancelConnect(id, accountId === undefined ? undefined : { accountId });
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      }
    },
    [state],
  );

  const onRetentionConfirm = useCallback(
    async (choice: RetentionChoice) => {
      if (!retention || retentionPending) return;
      const { source, mode, accountId } = retention;
      setRetentionPending(true);
      state.setDisconnecting(source);
      state.setError(null);
      // The window's warm first pages and Inbox counts may hold this account: drop them before main hears
      // of it, and read none while it runs (D3).
      const resume = pauseAccountReads();
      try {
        const result =
          mode === 'delete'
            ? await brief().deleteSourceData(source, accountId === undefined ? undefined : { accountId })
            : await brief().disconnectConnector(source, {
                retention: choice,
                ...(accountId === undefined ? {} : { accountId }),
              });
        if (result.revokeUrl) state.setRevokeUrls((prev) => ({ ...prev, [source]: result.revokeUrl! }));
        setRetention(null);
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        resume();
        state.setDisconnecting(null);
        setRetentionPending(false);
      }
    },
    [retention, retentionPending, state],
  );

  const onRetryRetention = useCallback(
    async (source: string, operationId: string) => {
      if (retentionPending) return;
      setRetentionPending(true);
      state.setDisconnecting(source);
      state.setError(null);
      // A retry can resume an unfinished Delete: the same pause as its first attempt (D3).
      const resume = pauseAccountReads();
      try {
        const result = await brief().retrySourceRetention(operationId);
        if (result === 'unavailable')
          state.setError('That disconnection is no longer pending. Settings has been refreshed.');
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        resume();
        state.setDisconnecting(null);
        setRetentionPending(false);
      }
    },
    [state, retentionPending],
  );

  const onDisconnect = useCallback(
    async (id: string) => {
      if (isRetentionSource(id)) {
        setRetention({ source: id, mode: 'disconnect', key: Date.now() });
        return;
      }
      if (!window.confirm(connectorCopy(id).disconnectConfirm)) return;
      state.setBusy(true);
      state.setDisconnecting(id);
      state.setError(null);
      const resume = pauseAccountReads();
      try {
        const result = await brief().disconnectConnector(id);
        if (result.revokeUrl) state.setRevokeUrls((prev) => ({ ...prev, [id]: result.revokeUrl! }));
        await state.refresh();
      } catch (err) {
        state.setError(ipcErrorText(err));
      } finally {
        resume();
        state.setDisconnecting(null);
        state.setBusy(false);
      }
    },
    [state],
  );
  const onRevoke = useCallback(
    async (url: string) => {
      try {
        await brief().openExternal(url);
      } catch (err) {
        state.setError(ipcErrorText(err));
      }
    },
    [state],
  );

  return {
    retention,
    setRetention,
    retentionPending,
    onCancelConnect,
    onRetentionConfirm,
    onRetryRetention,
    onDisconnect,
    onRevoke,
    checkingAccount,
    onCheckBrowserAccount,
    signedInChoices,
    signedInBusy,
    onConnectSignedIn,
    onDismissSignedIn,
  };
}
