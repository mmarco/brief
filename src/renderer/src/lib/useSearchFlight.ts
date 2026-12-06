/**
 * One search surface's results behind a single flight (lib/singleFlight.ts,
 * D30). The SearchBar dropdown and SearchPage each hold one.
 *
 * The key is the typed text plus the Search page's source tab
 * (add-search-source-filters; the dropdown is always All). There are no modes
 * (basic-rag-search): main always searches hybrid and says when it fell back.
 * A reply for an older query or tab is dropped like any other.
 *
 *   request(q, tab) ─▶ single flight ─▶ brief:search ─▶ results + resultsQuery + resultsGroup
 *                                               └▶ failed (the newest query's search threw)
 *   cancel()   ─▶ a reply on its way is dropped; the rows on screen stay
 *   clear()    ─▶ cancel, and forget the rows on screen
 */

import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SearchResults } from '../../../shared/web/types.js';
import { createSingleFlight, type SingleFlight } from './singleFlight.js';
import type { SearchGroupId } from '../../../shared/web/searchGroups.js';

type Lane = 'foreground' | 'background';
/** A scope change supersedes the preceding request, even with identical query text. */
const keyOf = (query: string, group: SearchGroupId, lane: Lane = 'foreground', contactId?: string): string =>
  JSON.stringify({ query, group, lane, contactId });
const ofKey = (key: string) =>
  JSON.parse(key) as { query: string; group: SearchGroupId; lane: Lane; contactId?: string };

export interface SearchFlight {
  /** The rows on screen, or null before the first reply and after clear(). */
  results: SearchResults | null;
  /** The query `results` answer, for highlighting. */
  resultsQuery: string;
  /** The tab `results` answer. */
  resultsGroup: SearchGroupId;
  resultsContactId: string | undefined;
  /** The newest search failed. The next request clears it. */
  failed: boolean;
  request(query: string, group?: SearchGroupId, contactId?: string): void;
  refresh(query: string, group?: SearchGroupId, lane?: Lane, contactId?: string): void;
  cancel(): void;
  clear(): void;
}

/** `logTag` prefixes the warning a failed search logs, e.g. `[search]`. */
export function useSearchFlight(logTag: string): SearchFlight {
  const [results, setResults] = useState<SearchResults | null>(null);
  const [resultsQuery, setResultsQuery] = useState('');
  const [resultsGroup, setResultsGroup] = useState<SearchGroupId>('all');
  const [resultsContactId, setResultsContactId] = useState<string>();
  const [failed, setFailed] = useState(false);

  const flightRef = useRef<SingleFlight | null>(null);
  flightRef.current ??= createSingleFlight<SearchResults>(
    (key) => {
      const { query, group, lane, contactId } = ofKey(key);
      if (contactId) return brief(lane).search(query, { group, contactId });
      return group === 'all' ? brief(lane).search(query) : brief(lane).search(query, { group });
    },
    (key, r) => {
      const { query, group, contactId } = ofKey(key);
      setResults(r);
      setResultsQuery(query);
      setResultsGroup(group);
      setResultsContactId(contactId);
      setFailed(false);
    },
    (_q, err) => {
      // eslint-disable-next-line no-console
      console.warn(`${logTag} IPC failed:`, err);
      setFailed(true);
    },
  );
  useEffect(() => () => flightRef.current?.cancel(), []);

  const request = useCallback((q: string, group: SearchGroupId = 'all', contactId?: string) => {
    setFailed(false);
    flightRef.current?.request(keyOf(q, group, 'foreground', contactId));
  }, []);
  const refresh = useCallback(
    (q: string, group: SearchGroupId = 'all', lane: Lane = 'foreground', contactId?: string) => {
      setFailed(false);
      flightRef.current?.refresh(keyOf(q, group, lane, contactId));
    },
    [],
  );
  const cancel = useCallback(() => flightRef.current?.cancel(), []);
  const clear = useCallback(() => {
    flightRef.current?.cancel();
    setResults(null);
    setFailed(false);
  }, []);

  return { results, resultsQuery, resultsGroup, resultsContactId, failed, request, refresh, cancel, clear };
}
