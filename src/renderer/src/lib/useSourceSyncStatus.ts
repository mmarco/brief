import { brief } from './brief.js';
import { useEffect, useState } from 'react';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';

export const SOURCE_SYNC_POLL_MS = 5000;

export interface SourceSyncStatusState {
  rows: SourceSyncSnapshot[];
  /** True when the newest poll failed: the rows shown are an old snapshot. */
  stale: boolean;
  /** False until the first read settles, so a view never reads "no sources" before it has asked. */
  loaded?: boolean | undefined;
}

/**
 * Polls per-account check status while the view is mounted: one read at once,
 * then every five seconds. A failed read keeps the last rows but marks them
 * stale, so a view never keeps saying "Checking now" from an old snapshot.
 * Its own IPC failure never affects the rest of the page.
 */
export function useSourceSyncStatus(intervalMs: number = SOURCE_SYNC_POLL_MS): SourceSyncStatusState {
  const [state, setState] = useState<SourceSyncStatusState>({ rows: [], stale: false, loaded: false });
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let again = false;
    const update = async (): Promise<void> => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      clearTimeout(timer);
      try {
        const rows = await brief().listSourceSyncStatus();
        if (live) setState({ rows, stale: false, loaded: true });
      } catch {
        if (live) setState((old) => (old.stale ? old : { rows: old.rows, stale: true, loaded: true }));
      } finally {
        reading = false;
        if (live) timer = setTimeout(() => void update(), again ? 100 : intervalMs);
        again = false;
      }
    };
    const unsubscribe = brief().onConnectorStatusChanged?.(() => {
      if (reading) {
        again = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void update(), 100);
    });
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (reading) {
        again = true;
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => void update(), 100);
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    void update();
    return () => {
      live = false;
      unsubscribe?.();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
      clearTimeout(timer);
    };
  }, [intervalMs]);
  return state;
}
