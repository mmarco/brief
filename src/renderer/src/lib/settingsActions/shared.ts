import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConnectorState, Preferences } from '../../../../shared/web/types.js';
import type { WhatsappHistory } from '../../../../shared/web/sourceStatusMetadata.js';
import { brief, type BriefApi } from '../brief.js';
import { ipcErrorText } from '../ipcErrorText.js';
import { SOURCE_SYNC_POLL_MS, useSourceSyncStatus } from '../useSourceSyncStatus.js';
import { useBootBanner } from '../bootBanner.js';
import { useConnectorStatusChanged } from '../useConnectorStatusChanged.js';
import { useBrowserSignInTakeover } from '../browserSignInTakeoverContext.js';
import { BROWSER_SOURCE_PROVIDER } from '../../../../shared/web/browserSession.js';

type ConnectOptions = Parameters<BriefApi['connectConnector']>[1];
const SIGN_IN_STATES = new Set(['sign-in-needed', 'sign-in-again', 'reconnect-needed']);

function expectsBrowserSignIn(id: string, options: ConnectOptions, statuses: readonly ConnectorState[]): boolean {
  // Slack and WhatsApp enter sign-in even for held accounts. The others can reuse an existing session.
  if (!options?.accountKey || options.googlePermissions || id === 'slack' || id === 'whatsapp') return true;
  const account = statuses.find((row) => row.id === id)?.accounts?.find(({ key }) => key === options.accountKey);
  return account !== undefined && SIGN_IN_STATES.has(account.state);
}

function useBrowserSourceConnect(statuses: readonly ConnectorState[]) {
  const signIn = useBrowserSignInTakeover();
  return useCallback(
    (id: string, options?: ConnectOptions) => {
      if (!signIn || !expectsBrowserSignIn(id, options, statuses)) {
        return options ? brief().connectConnector(id, options) : brief().connectConnector(id);
      }
      return signIn.run({ mode: 'account', provider: BROWSER_SOURCE_PROVIDER[id]! }, (requestId) =>
        brief().connectConnector(id, { ...options, browserSignInRequestId: requestId }),
      );
    },
    [signIn, statuses],
  );
}

/** One status flight survives concurrent connector changes and ignores late unmount replies. */
function useStatusRefresh() {
  const [statusAvailability, setStatusAvailability] = useState<'loading' | 'current' | 'unavailable'>('loading');
  const [historyAvailability, setHistoryAvailability] = useState<'loading' | 'current' | 'unavailable'>('loading');
  const statusFlight = useRef<{
    live: boolean;
    pending: Promise<void> | null;
    dirty: boolean;
    generation: number;
    /** The read that follows a failed read. Without it, 1 slow read left Settings on "Status unavailable". */
    retry: ReturnType<typeof setTimeout> | undefined;
  }>({
    live: true,
    pending: null,
    dirty: false,
    generation: 0,
    retry: undefined,
  });
  const [statuses, setStatuses] = useState<ConnectorState[]>([]);
  const [whatsappHistory, setWhatsappHistory] = useState<WhatsappHistory>({});
  const refresh = useCallback((): Promise<void> => {
    const flight = statusFlight.current;
    if (!flight.live) return Promise.resolve();
    if (flight.pending) {
      flight.dirty = true;
      return flight.pending;
    }
    const generation = flight.generation;
    const current = () => flight.live && flight.generation === generation;
    clearTimeout(flight.retry);
    flight.retry = undefined;
    const run = (async () => {
      try {
        const rows = await brief().listConnectorStatus();
        if (!current()) return;
        setStatuses(rows);
        setStatusAvailability('current');
        const currentIds = new Set(
          rows
            .find((row) => row.id === 'whatsapp')
            ?.accounts?.filter((a) => a.state !== 'cleanup-pending')
            .map((a) => a.id),
        );
        setWhatsappHistory((old) => Object.fromEntries(Object.entries(old).filter(([id]) => currentIds.has(id))));
        if (rows.some((row) => row.id === 'whatsapp' && row.accounts?.length)) {
          setHistoryAvailability('loading');
          try {
            const history = await brief().getWhatsappHistory();
            if (current()) {
              const ids = new Set(
                rows
                  .find((row) => row.id === 'whatsapp')
                  ?.accounts?.filter((a) => a.state !== 'cleanup-pending')
                  .map((a) => a.id),
              );
              setWhatsappHistory(Object.fromEntries(Object.entries(history).filter(([id]) => ids.has(id))));
              setHistoryAvailability('current');
            }
          } catch {
            if (current()) setHistoryAvailability('unavailable');
          }
        } else {
          setWhatsappHistory({});
          setHistoryAvailability('current');
        }
      } catch {
        if (current()) {
          setStatusAvailability('unavailable');
          flight.retry = setTimeout(() => void refresh(), SOURCE_SYNC_POLL_MS);
        }
      }
    })();
    flight.pending = run;
    void run.finally(() => {
      if (flight.pending === run) flight.pending = null;
      if (flight.live && flight.dirty) {
        flight.dirty = false;
        void refresh();
      }
    });
    return run;
  }, []);

  return { statusAvailability, historyAvailability, statusFlight, statuses, whatsappHistory, refresh };
}

export function useSettingsState() {
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const { statusAvailability, historyAvailability, statusFlight, statuses, whatsappHistory, refresh } =
    useStatusRefresh();
  const connectBrowserSource = useBrowserSourceConnect(statuses);
  const { rows: syncStatuses, stale: syncStale, loaded: syncLoaded } = useSourceSyncStatus();
  const [busy, setBusy] = useState(false);
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [appBundlePath, setAppBundlePath] = useState('');
  const [revokeUrls, setRevokeUrls] = useState<Record<string, string>>({});
  const [connectingId, setConnectingId] = useState<string | null>(null);
  const { banner, clear: clearBootBanner } = useBootBanner();

  useEffect(() => {
    const flight = statusFlight.current;
    flight.live = true;
    flight.generation++;
    let live = true;
    void brief()
      .getPreferences()
      .then((p) => {
        if (live) setPrefs(p);
      })
      .catch((err) => {
        if (live) setError(ipcErrorText(err));
      });
    void refresh();
    void brief()
      .getAppBundlePath()
      .then((path) => {
        if (live) setAppBundlePath(path);
      })
      .catch(() => {});
    return () => {
      live = false;
      flight.live = false;
      flight.dirty = false;
      flight.generation++;
      clearTimeout(flight.retry);
      flight.retry = undefined;
    };
  }, [refresh]);

  const onConnectorStatusChanged = useCallback(() => void refresh(), [refresh]);
  useConnectorStatusChanged(onConnectorStatusChanged);
  useEffect(() => {
    const returned = () => {
      if (document.visibilityState === 'visible') void refresh();
    };
    window.addEventListener('focus', returned);
    document.addEventListener('visibilitychange', returned);
    return () => {
      window.removeEventListener('focus', returned);
      document.removeEventListener('visibilitychange', returned);
    };
  }, [refresh]);
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => clearBootBanner(), 8000);
    return () => clearTimeout(t);
  }, [banner, clearBootBanner]);
  useEffect(() => {
    if (banner === 'fda-granted') {
      console.log('[FDA] boot banner granted; refreshing statuses');
      void refresh();
    }
  }, [banner, refresh]);

  return {
    prefs,
    /** Preferences main just returned (Setup's observed Full Disk Access grant), so the Messages connect gate reads them. */
    setPrefs,
    statusAvailability,
    historyAvailability,
    statuses,
    syncStatuses,
    syncLoaded,
    syncStale,
    busy,
    setBusy,
    disconnecting,
    setDisconnecting,
    error,
    setError,
    appBundlePath,
    revokeUrls,
    setRevokeUrls,
    whatsappHistory,
    connectingId,
    connectBrowserSource,
    setConnectingId,
    banner,
    refresh,
  };
}

export type SettingsState = ReturnType<typeof useSettingsState>;

/** Shared request state deliberately does not swallow a brand's result handling. */
export async function runConnect(
  state: SettingsState,
  id: string,
  work: () => Promise<{ error?: string } | undefined>,
  trackConnecting = true,
): Promise<void> {
  state.setBusy(true);
  if (trackConnecting) state.setConnectingId(id);
  state.setError(null);
  try {
    const result = await work();
    if (result?.error) state.setError(result.error);
    await state.refresh();
  } catch (err) {
    state.setError(ipcErrorText(err));
  } finally {
    if (trackConnecting) state.setConnectingId(null);
    state.setBusy(false);
  }
}
