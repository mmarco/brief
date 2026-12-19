import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/imessageBackfill.js';
import { DEFAULT_MAIL_BACKFILL_DAYS } from '../../../../shared/web/appleMailBackfill.js';
import { brief } from '../brief.js';
import { ipcErrorText } from '../ipcErrorText.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';

/** The Apple sources. Mail, Notes, Calendar and Contacts read iCloud; only Messages reads this Mac. */
export type AppleConnectorId = 'apple-calendar' | 'apple-contacts' | 'imessage' | 'apple-notes' | 'apple-mail';

export function isAppleConnector(id: string): id is AppleConnectorId {
  return (
    id === 'apple-calendar' ||
    id === 'apple-contacts' ||
    id === 'imessage' ||
    id === 'apple-notes' ||
    id === 'apple-mail'
  );
}

/** Messages is the only source that needs Full Disk Access. */
function useFdaWatcher(state: SettingsState) {
  const [fdaDetected, setFdaDetected] = useState(false);
  useEffect(() => {
    if (!state.prefs || state.prefs.permissions.full_disk_access === 'granted') return;
    const denied = state.statuses.some((s) => s.id === 'imessage' && s.status === 'permission-denied');
    if (!denied) return;
    console.log('[FDA] starting live watcher (FDA denied)');
    void brief().startFdaWatcher();
    const unsubscribe = brief().onFdaWatcherGrant(() => {
      console.log('[FDA] live watcher fired grant; showing banner');
      setFdaDetected(true);
    });
    return () => {
      unsubscribe();
      void brief().stopFdaWatcher();
    };
  }, [state.prefs, state.statuses]);
  return { fdaDetected, setFdaDetected };
}

export function useAppleActions(state: SettingsState) {
  /** Connect of Messages waits for Full Disk Access. */
  const [pendingFdaConnect, setPendingFdaConnect] = useState(false);
  const [imessageBackfillDays, setImessageBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const [mailBackfillDays, setMailBackfillDays] = useState<number>(DEFAULT_MAIL_BACKFILL_DAYS);
  const { fdaDetected, setFdaDetected } = useFdaWatcher(state);

  const connectApple = useCallback(
    async (id: AppleConnectorId, accountKey?: string) => {
      if (id === 'imessage') {
        if (state.prefs?.permissions?.full_disk_access !== 'granted') {
          setPendingFdaConnect(true);
          return;
        }
        state.setBusy(true);
        state.setError(null);
        try {
          await brief().connectConnector(id, { backfillDays: imessageBackfillDays });
          await state.refresh();
        } catch (err) {
          state.setError(ipcErrorText(err));
        } finally {
          state.setBusy(false);
        }
        return;
      }
      // Mail, Notes, Calendar and Contacts sign in the 1 Apple Account in Chrome (add-browser-session-sources D12).
      await runConnect(state, id, () =>
        id === 'apple-calendar' && accountKey !== undefined
          ? state.connectBrowserSource(id, { accountKey })
          : id === 'apple-mail'
            ? state.connectBrowserSource(id, { backfillDays: mailBackfillDays })
            : state.connectBrowserSource(id),
      );
    },
    [state, imessageBackfillDays, mailBackfillDays],
  );

  const onCancelFda = useCallback(() => {
    console.log('[FDA] modal cancelled');
    setPendingFdaConnect(false);
  }, []);
  const onOpenFdaSettings = useCallback(async () => {
    try {
      await brief().openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
    } catch (err) {
      state.setError(ipcErrorText(err));
    }
  }, [state]);
  const onRestartForFda = useCallback(async () => {
    console.log('[FDA] requesting restart');
    try {
      await brief().requestFdaRestart();
    } catch (err) {
      state.setError(ipcErrorText(err));
    }
  }, [state]);
  const onRestartFromBanner = useCallback(async () => {
    setFdaDetected(false);
    await onRestartForFda();
  }, [onRestartForFda, setFdaDetected]);

  return {
    pendingFdaConnect,
    fdaDetected,
    imessageBackfillDays,
    setImessageBackfillDays,
    mailBackfillDays,
    setMailBackfillDays,
    connectApple,
    onCancelFda,
    onOpenFdaSettings,
    onRestartForFda,
    onRestartFromBanner,
  };
}
