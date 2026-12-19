/**
 * /search?q=…[&chat=…][&in=…] shows full-window search results. The shared
 * top bar owns the only query field and updates this route as typing settles.
 *
 * Source tabs (add-search-source-filters, components/SearchSourceTabs.tsx):
 * `&in=` names the tab. A tab other than All searches again scoped to its
 * sources (main scopes the engine and the person leg), hides People, and
 * stops the online Drive leg unless it is Drive. Choosing a tab pushes a
 * history entry, so Back returns to the previous tab. Keyword-match counts are
 * their own request, asked once the results for the query have landed, so
 * counting never delays results; a late count for an older query is dropped.
 *
 * The URL owns the query (lib/useSearchPageInput.ts): typing in the top bar replaces
 * `?q=` after the 150 ms debounce, and this page searches whatever `?q=` holds,
 * on load and whenever it changes, so back, forward and reload agree with the
 * field (docs/designs/search-ask-chats.md §4.2).
 *
 * Explicit Assistant actions use the existing dock. Loading Search never sends.
 *
 * Single flight (lib/useSearchFlight.ts, D30): one search outstanding. When
 * `?q=` moves on before a reply lands, that reply is dropped and only the newest
 * query is sent. The rows on screen stay until the newest reply lands.
 *
 * Search applies the source tab and any selected Contact before ranking.
 * A keyword-only answer says so. A query
 * of fewer than 2 code points renders "Type at least 2 characters to search"
 * without a search call. Google Drive's online matches join Content
 * (lib/useOnlineDriveMatches.ts).
 */

import { brief } from '../lib/brief.js';
import { ChatFavoriteButton } from '../components/chat/ChatFavoriteButton';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useNavigationNavigate } from '../lib/navigationHistoryContext.js';
import { useListVisit } from '../lib/useCursorPages.js';
import { useVisitRowAnchor } from '../lib/useVisitRowAnchor.js';
import { SearchResultsPanel, SearchStatus, type PanelDrive } from '../components/SearchResultsPanel.js';
import { SearchSourceTabs, useSearchSourceGroups } from '../components/SearchSourceTabs.js';
import { isSearchable, searchQueryOf } from '../lib/searchTyping.js';
import { searchAskOf, searchHref } from '../lib/searchAskLink.js';
import { createSingleFlight, type SingleFlight } from '../lib/singleFlight.js';
import type { SearchCounts, SearchGroupId } from '../../../shared/web/searchGroups.js';
import { useSearchFlight } from '../lib/useSearchFlight.js';
import { useOnlineDriveMatches } from '../lib/useOnlineDriveMatches.js';
import { contentHref } from '../lib/openContent.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { accumulatePurges, purgeReaches, useSourceEvidencePurged } from '../lib/sourceEvidencePurge.js';
import type { SourceEvidencePurge } from '../../../shared/web/sourceLifecycle.js';
import { useSearchPickerState } from '../lib/searchPickerContext.js';

export function SearchPage(): JSX.Element {
  const location = useLocation();
  const navigateDrilldown = useNavigationNavigate('drilldown');
  const navigateUpdate = useNavigationNavigate('update');
  const resultsRef = useRef<HTMLDivElement>(null);
  const visit = useListVisit();

  const link = useMemo(() => searchAskOf(location.search), [location.search]);
  const query = useMemo(() => searchQueryOf(link.q ?? ''), [link.q]);
  const contactId = link.contactId;
  const { open: contactPickerOpen } = useSearchPickerState();
  const searchable = isSearchable(query) || Boolean(contactId);
  const groups = useSearchSourceGroups();
  // A tab whose sources Brief no longer holds reads as All; before the summaries land, the address decides.
  const group: SearchGroupId = groups === null || groups.includes(link.group) ? link.group : 'all';
  const {
    results: flightResults,
    resultsQuery,
    resultsGroup,
    resultsContactId,
    failed,
    request,
    refresh,
    clear,
  } = useSearchFlight('[SearchPage]');
  // Delete from Brief accepted in any window removes the record's result at once, then Search is asked again.
  const [purged, setPurged] = useState<SourceEvidencePurge>({ recordIds: [], accountIds: [] });
  const scopedResults = resultsContactId === contactId ? flightResults : null;
  const shownResults = useMemo(
    () =>
      scopedResults && (purged.recordIds.length || purged.accountIds.length)
        ? {
            ...scopedResults,
            sourceHits: (scopedResults.sourceHits ?? []).filter(
              (hit) => !purgeReaches(purged, hit.recordId, hit.accountId),
            ),
            files: (scopedResults.files ?? []).filter(
              (file) => !file.recordId || !purgeReaches(purged, file.recordId, file.accountId),
            ),
          }
        : scopedResults,
    [scopedResults, purged],
  );
  // The query goes to Google only on a tab the address chose for it (All or Drive): a scoped tab
  // whose sources are gone reads as All locally, but never sends its query online.
  const driveAllowed =
    !contactId &&
    !contactPickerOpen &&
    (link.group === 'all' || link.group === 'drive') &&
    (group === 'all' || group === 'drive');
  const onlineDrive = useOnlineDriveMatches(query, isSearchable(query) && driveAllowed);
  const {
    request: requestCounts,
    invalidate: invalidateCounts,
    clear: clearCounts,
    query: countsQuery,
    value: countsValue,
  } = useSearchCounts();
  const drive: PanelDrive = {
    result: driveAllowed ? onlineDrive.result : null,
    resultQuery: driveAllowed ? onlineDrive.resultQuery : null,
    status: driveAllowed ? onlineDrive.status : null,
    pending: driveAllowed && onlineDrive.pending,
    opening: onlineDrive.opening,
    onOpen: (hit) => {
      void onlineDrive.open(hit, (recordId) => navigateDrilldown(contentHref(recordId)));
    },
  };

  useEffect(() => {
    if (!searchable) {
      clear();
      clearCounts();
      return;
    }
    request(query, group, contactId);
  }, [query, group, contactId, searchable, request, clear, clearCounts]);
  // Counts follow the results: asked once the reply for this query has landed, never before it.
  // A source change invalidates them; the refreshed results then ask again, so counts always follow the results they sit beside.
  const landed = shownResults !== null && resultsQuery === query;
  useEffect(() => {
    if (isSearchable(query) && landed) requestCounts(query, contactId);
  }, [landed, query, contactId, requestCounts, shownResults]);
  useSourceDataChanged(
    useCallback(() => {
      if (!searchable) return;
      invalidateCounts();
      refresh(query, group, landed ? 'background' : 'foreground', contactId);
    }, [searchable, query, group, contactId, landed, refresh, invalidateCounts]),
  );
  useSourceEvidencePurged((change) => {
    setPurged((old) => accumulatePurges(old, change));
    if (!searchable) return;
    invalidateCounts();
    refresh(query, group, 'background', contactId);
  });

  const chooseGroup = useCallback(
    (next: SearchGroupId) => {
      navigateUpdate(searchHref(link.q ?? '', link.chatId, next, contactId, link.contactAt));
    },
    [navigateUpdate, link.q, link.chatId, contactId, link.contactAt],
  );
  const shownCounts = countsQuery === searchCountsScope(query, contactId) && isSearchable(query) ? countsValue : null;
  // Files Google matched that Brief has not imported join the Drive count once Google answered this query.
  // An imported file is already in Brief's own count when its metadata matches, so it is never added twice.
  const driveExtra =
    driveAllowed && onlineDrive.resultQuery === query && onlineDrive.result
      ? onlineDrive.result.hits.filter((hit) => !hit.recordId).length
      : 0;
  const rowsShown =
    shownResults !== null && resultsQuery === query && resultsGroup === group
      ? (shownResults.sourceHits ?? []).length + (shownResults.files ?? []).length
      : 0;
  // Rows on screen for an older tab stay until the newest reply lands, without People when the tab is not All.
  const showPeople = (shownResults === null ? group : resultsGroup) === 'all';
  // Those rows are dimmed and marked busy, so a tab never seems to vouch for another tab's rows.
  // A failed newest search is not updating: the status line says it failed instead.
  const updating = shownResults !== null && searchable && !failed && (resultsQuery !== query || resultsGroup !== group);
  useVisitRowAnchor(
    resultsRef,
    visit,
    `search:${query}:${group}:${contactId ?? ''}`,
    shownResults !== null && resultsQuery === query && resultsGroup === group && !updating && !failed,
    `${rowsShown}:${onlineDrive.resultQuery === query ? (onlineDrive.result?.hits.length ?? 0) : 0}`,
    'a[role="option"][href]',
    'href',
  );

  return (
    <main className="page page--search">
      <header className="search-page__header">
        <div className="search-page__tabs-row">
          {searchable && groups !== null ? (
            <SearchSourceTabs
              groups={groups}
              selected={group}
              counts={shownCounts}
              driveExtra={driveExtra}
              onSelect={chooseGroup}
            />
          ) : null}
          {link.q?.trim() || contactId ? (
            <ChatFavoriteButton
              compact
              target={{ kind: 'search', query: link.q ?? '', ...(contactId ? { contactId } : {}) }}
            />
          ) : null}
        </div>
      </header>{' '}
      <SearchStatus failed={failed && shownResults !== null} contentStatus={shownResults?.contentStatus ?? null} />
      <div
        id="search-results"
        ref={resultsRef}
        className={updating ? 'search-page__results search-page__results--updating' : 'search-page__results'}
        aria-busy={updating}
        role={groups !== null && searchable ? 'tabpanel' : undefined}
        aria-labelledby={groups !== null && searchable ? `search-tab-${group}` : undefined}
      >
        {!searchable ? (
          <div className="search-empty">Type at least 2 characters to search</div>
        ) : shownResults === null && failed ? (
          // The online Drive leg is independent: its matches still show when the local search failed.
          <SearchResultsPanel
            results={{ contacts: [], contentStatus: 'unavailable', sourceHits: [] }}
            query={query}
            mode="full"
            drive={drive}
            showPeople={showPeople}
          />
        ) : shownResults === null ? (
          <div className="search-empty">Searching…</div>
        ) : (
          <SearchResultsPanel
            results={shownResults}
            query={resultsQuery}
            mode="full"
            drive={drive}
            showPeople={showPeople}
          />
        )}
      </div>
    </main>
  );
}

/**
 * The tabs' keyword-match counts for the page's query (brief:searchCounts), behind
 * their own single flight so a late count for an older query is dropped. Asked
 * once per query (a tab change keeps them), again after `invalidate` (a source
 * change) and while the last counts were taken during indexing. A failed count
 * shows no numbers; the results are unaffected.
 */
interface CountsFlight {
  query: string | null;
  value: SearchCounts | null;
  request(query: string, contactId?: string): void;
  invalidate(): void;
  clear(): void;
}
const searchCountsScope = (query: string, contactId?: string) => JSON.stringify([query, contactId ?? null]);
function useSearchCounts(): CountsFlight {
  const [state, setState] = useState<{ query: string | null; value: SearchCounts | null }>({
    query: null,
    value: null,
  });
  const flightRef = useRef<SingleFlight | null>(null);
  const askedRef = useRef<string | null>(null);
  const answeredQueryRef = useRef<string | null>(null);
  const staleRef = useRef(false);
  const indexingRef = useRef(false);
  const countsKey = (query: string, lane: 'foreground' | 'background'): string => `${lane}\u0000${query}`;
  const countsQuery = (key: string): string => key.slice(key.indexOf('\u0000') + 1);
  flightRef.current ??= createSingleFlight<SearchCounts>(
    (key) => {
      const [query, contactId] = JSON.parse(countsQuery(key)) as [string, string | null];
      const api = brief(key.startsWith('background\u0000') ? 'background' : 'foreground');
      return contactId ? api.searchCounts(query, contactId) : api.searchCounts(query);
    },
    (key, value) => {
      answeredQueryRef.current = countsQuery(key);
      indexingRef.current = value.indexing;
      setState({ query: countsQuery(key), value });
    },
    (key, err) => {
      answeredQueryRef.current = countsQuery(key);
      console.warn('[SearchPage] counts failed:', err);
      indexingRef.current = false;
      setState({ query: countsQuery(key), value: null });
    },
  );
  useEffect(() => () => flightRef.current?.cancel(), []);
  const flight = useMemo<Omit<CountsFlight, 'query' | 'value'>>(
    () => ({
      request: (query, contactId) => {
        const q = searchCountsScope(query, contactId);
        const again = staleRef.current || indexingRef.current;
        if (askedRef.current === q && !again) return;
        askedRef.current = q;
        staleRef.current = false;
        // Asking again must not take a reply already on its way for older data.
        const key = countsKey(q, again && answeredQueryRef.current === q ? 'background' : 'foreground');
        if (again) flightRef.current?.refresh(key);
        else flightRef.current?.request(key);
      },
      invalidate: () => {
        staleRef.current = true;
      },
      clear: () => {
        askedRef.current = null;
        answeredQueryRef.current = null;
        staleRef.current = false;
        indexingRef.current = false;
        flightRef.current?.cancel();
        setState({ query: null, value: null });
      },
    }),
    [],
  );
  return useMemo(() => ({ ...flight, ...state }), [flight, state]);
}
