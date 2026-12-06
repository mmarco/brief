/**
 * Google Drive's online content matches for the typed query (google-drive-files,
 * search-ask-together). They join Content quietly: this hook fetches them, and
 * SearchResultsPanel merges them into the Content rows (mergeDriveMatches).
 *
 *   query settles ─▶ 300 ms ─▶ brief:onlineDriveSearch ─▶ result for that query
 *
 * A newer query cancels the older request and a late reply is ignored. There
 * is no loading state to show: `result` is null until the reply for `query`
 * lands. `status` keeps the last known coverage across queries, so the one
 * disclosure line ("Drive matches come from Google") does not flicker while
 * typing, and `pending` shows it while a query is on its way to Google even
 * before the first reply says whether Drive is connected. `open` resolves a
 * match to its imported record when there is one, and otherwise opens the
 * file in the browser.
 */
import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { DriveOnlineHit, DriveOnlineSearchResult } from '../../../shared/web/googleDriveSearch.js';

/** How long the query must settle before it is sent to Google (the local leg's own debounce comes first). */
export const DRIVE_SEARCH_DELAY_MS = 300;

export interface OnlineDriveMatches {
  /** The reply for `resultQuery`, or null while none has landed for the current query. */
  result: DriveOnlineSearchResult | null;
  resultQuery: string | null;
  /** The last coverage Google reported, kept across queries; null before the first reply. */
  status: DriveOnlineSearchResult['status'] | null;
  /** A query is on its way to Google now (the disclosure shows while it is). */
  pending: boolean;
  /** The file being resolved, while a match is opening. */
  opening: string | null;
  /** Open a match: its record when Brief has one, else the file in the browser. `onRecord` receives the record id. */
  open(hit: DriveOnlineHit, onRecord: (recordId: string) => void): Promise<void>;
}

export function useOnlineDriveMatches(query: string, enabled: boolean): OnlineDriveMatches {
  const [result, setResult] = useState<DriveOnlineSearchResult | null>(null);
  const [resultQuery, setResultQuery] = useState<string | null>(null);
  const [status, setStatus] = useState<DriveOnlineSearchResult['status'] | null>(null);
  const [pending, setPending] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const generation = useRef(0);
  const resolving = useRef<string | null>(null);

  useEffect(() => {
    const current = ++generation.current;
    if (resolving.current) {
      void brief().cancelDriveHit(resolving.current);
      resolving.current = null;
    }
    setResult(null);
    setResultQuery(null);
    setPending(false);
    if (!enabled) return undefined;
    const timer = window.setTimeout(() => {
      setPending(true);
      void brief()
        .onlineDriveSearch(query)
        .then((value) => {
          if (generation.current !== current) return;
          setResult(value);
          setResultQuery(query);
          setStatus(value.status);
          setPending(false);
        })
        .catch(() => {
          if (generation.current !== current) return;
          setResult({ status: 'unavailable', hits: [] });
          setResultQuery(query);
          setStatus('unavailable');
          setPending(false);
        });
    }, DRIVE_SEARCH_DELAY_MS);
    return () => {
      ++generation.current;
      window.clearTimeout(timer);
      void brief().cancelOnlineDriveSearch();
      if (resolving.current) void brief().cancelDriveHit(resolving.current);
    };
  }, [query, enabled]);

  const open = useCallback(async (hit: DriveOnlineHit, onRecord: (recordId: string) => void) => {
    if (hit.recordId) {
      onRecord(hit.recordId);
      return;
    }
    if (resolving.current) return;
    const requestId = crypto.randomUUID();
    const current = generation.current;
    resolving.current = requestId;
    setOpening(hit.fileId);
    try {
      const recordId = await brief().resolveDriveHit(hit.accountId, hit.fileId, requestId);
      if (generation.current !== current) return;
      if (recordId) onRecord(recordId);
      else await brief().openExternal(hit.webViewLink);
    } catch {
      if (generation.current === current) await brief().openExternal(hit.webViewLink);
    } finally {
      if (resolving.current === requestId) {
        resolving.current = null;
        setOpening(null);
      }
    }
  }, []);

  return { result, resultQuery, status, pending, opening, open };
}
