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
    const update = async (): Promise<void> => {
      try {
        const rows = await brief().listSourceSyncStatus();
        if (live) setState({ rows, stale: false, loaded: true });
      } catch {
        if (live) setState((old) => (old.stale ? old : { rows: old.rows, stale: true, loaded: true }));
      } finally {
        if (live) timer = setTimeout(() => void update(), intervalMs);
      }
    };
    void update();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [intervalMs]);
  return state;
}
