import { useCallback, useEffect, useState } from 'react';
import type { ExplainerConnectorId } from '../../components/ExplainerModal.js';
import { DEFAULT_BACKFILL_DAYS } from '../../../../shared/web/imessageBackfill.js';
import { DEFAULT_MAIL_BACKFILL_DAYS } from '../../../../shared/web/appleMailBackfill.js';
import { brief } from '../brief.js';
import type { SettingsState } from './shared.js';
import { runConnect } from './shared.js';

export const FDA_GATED_CONNECTORS = new Set(['apple-notes', 'imessage', 'apple-mail']);

export function isExplainerConnector(id: string): id is ExplainerConnectorId {
  return id === 'apple-contacts' || id === 'apple-calendar';
}

function useFdaWatcher(state: SettingsState) {
  const [fdaDetected, setFdaDetected] = useState(false);
  useEffect(() => {
    if (!state.prefs || state.prefs.permissions.full_disk_access === 'granted') return;
    const denied = state.statuses.some((s) => FDA_GATED_CONNECTORS.has(s.id) && s.status === 'permission-denied');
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
  const [pendingContactsConnect, setPendingContactsConnect] = useState<ExplainerConnectorId | null>(null);
  const [pendingFdaConnect, setPendingFdaConnect] = useState<'apple-notes' | 'imessage' | 'apple-mail' | null>(null);
  const [imessageBackfillDays, setImessageBackfillDays] = useState<number>(DEFAULT_BACKFILL_DAYS);
  const [mailBackfillDays, setMailBackfillDays] = useState<number>(DEFAULT_MAIL_BACKFILL_DAYS);
  const { fdaDetected, setFdaDetected } = useFdaWatcher(state);

  const connectApple = useCallback(
    async (
      id: 'apple-calendar' | 'apple-contacts' | 'imessage' | 'apple-notes' | 'apple-mail',
      accountKey?: string,
    ) => {
      if (id === 'apple-calendar' && accountKey !== undefined) {
        await runConnect(state, id, () => brief().connectConnector(id, { accountKey }));
        return;
      }
      if (isExplainerConnector(id)) {
        setPendingContactsConnect(id);
        return;
      }
      if (state.prefs?.permissions?.full_disk_access !== 'granted') {
        setPendingFdaConnect(id);
        return;
      }
      if (id === 'imessage') {
        state.setBusy(true);
        state.setError(null);
        try {
          await brief().connectConnector(id, { backfillDays: imessageBackfillDays });
          await state.refresh();
        } catch (err) {
          state.setError((err as Error).message);
        } finally {
          state.setBusy(false);
        }
        return;
      }
      await runConnect(state, id, () =>
        id === 'apple-mail'
          ? brief().connectConnector(id, { backfillDays: mailBackfillDays })
          : brief().connectConnector(id),
      );
    },
    [state, imessageBackfillDays, mailBackfillDays],
  );

  const onCancelExplainer = useCallback(() => setPendingContactsConnect(null), []);
  const onContinueExplainer = useCallback(async () => {
    const id = pendingContactsConnect;
    setPendingContactsConnect(null);
    if (!id) return;
    state.setBusy(true);
    state.setError(null);
    state.setRevokeUrls((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    try {
      await brief().connectConnector(id);
      await state.refresh();
    } catch (err) {
      state.setError((err as Error).message);
    } finally {
      state.setBusy(false);
    }
  }, [pendingContactsConnect, state]);

  const onCancelFda = useCallback(() => {
    console.log('[FDA] modal cancelled');
    setPendingFdaConnect(null);
  }, []);
  const onOpenFdaSettings = useCallback(async () => {
    try {
      await brief().openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
    } catch (err) {
      state.setError((err as Error).message);
    }
  }, [state]);
  const onRestartForFda = useCallback(async () => {
    console.log('[FDA] requesting restart');
    try {
      await brief().requestFdaRestart();
    } catch (err) {
      state.setError((err as Error).message);
    }
  }, [state]);
  const onRestartFromBanner = useCallback(async () => {
    setFdaDetected(false);
    await onRestartForFda();
  }, [onRestartForFda, setFdaDetected]);

  return {
    pendingContactsConnect,
    pendingFdaConnect,
    fdaDetected,
    imessageBackfillDays,
    setImessageBackfillDays,
    mailBackfillDays,
    setMailBackfillDays,
    connectApple,
    onCancelExplainer,
    onContinueExplainer,
    onCancelFda,
    onOpenFdaSettings,
    onRestartForFda,
    onRestartFromBanner,
  };
}
