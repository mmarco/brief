/**
 * The Search page's source tabs (add-search-source-filters): All, Mail,
 * Messages, Calendar, Notes and Drive, from the one owner
 * shared/web/searchGroups.ts.
 *
 * - A tab shows only when one of its sources has an account that is enabled
 *   or keeps records (`useSearchSourceGroups`, read from the Content page's
 *   summaries and again after a source change). All always shows.
 * - Each tab but All carries its keyword-match count (`brief:searchCounts`);
 *   while the index is updating the counts are lower bounds, and the status
 *   under the tabs says so. A tab whose count stopped at the cap reads "N+".
 *   Records found only by meaning are not counted.
 * - A tablist: Left/Right (and Home/End) move to a tab and choose it. Choosing
 *   only navigates; it never sends anything to Ask.
 */
import { brief } from '../lib/brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScopeTabs } from './ui/scope-tabs.js';
import { SEARCH_GROUPS, type SearchCounts, type SearchGroupId } from '../../../shared/web/searchGroups.js';
import type { InspectionSummary } from '../../../shared/web/sourceInspection.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { createSingleFlight, type SingleFlight } from '../lib/singleFlight.js';

/** The tabs whose sources Brief holds, All first; null until the summaries are read. */
export function visibleGroups(summaries: readonly InspectionSummary[], hasTeams = false): SearchGroupId[] {
  const present = new Set(summaries.filter((s) => s.enabled || s.count > 0).map((s) => s.source as string));
  return SEARCH_GROUPS.filter(
    (group) =>
      !group.sources || (hasTeams && group.id === 'messages') || group.sources.some((source) => present.has(source)),
  ).map((group) => group.id);
}

export function useSearchSourceGroups(): SearchGroupId[] | null {
  const [groups, setGroups] = useState<SearchGroupId[] | null>(null);
  // One summaries read in flight and at most one waiting: a sync burst sends one change per account.
  const flightRef = useRef<SingleFlight | null>(null);
  flightRef.current ??= createSingleFlight<SearchGroupId[]>(
    async (lane) => {
      const reader = brief(lane === 'background' ? 'background' : 'foreground');
      const summaries = await reader.inspectionSummaries();
      const base = visibleGroups(summaries);
      if (base.includes('messages') || !reader.readTeamsView) return base;
      const teams = await reader.readTeamsView({ catalog: 'presence' }).catch(() => null);
      return teams?.hasMessages ? visibleGroups(summaries, true) : base;
    },
    (_key, next) => setGroups(next),
    // Without summaries every tab shows: a hidden source is worse than an empty tab.
    () => setGroups(SEARCH_GROUPS.map((group) => group.id)),
  );
  const read = useCallback((lane: 'foreground' | 'background' = 'foreground') => flightRef.current?.refresh(lane), []);
  useEffect(() => {
    read();
    return () => flightRef.current?.cancel();
  }, [read]);
  useSourceDataChanged(useCallback(() => read(groups ? 'background' : 'foreground'), [read, groups]));
  return groups;
}

/** A tab's count, or null for All and before counts land. */
export function tabCount(counts: SearchCounts | null, group: SearchGroupId, extra = 0): number | null {
  if (!counts || group === 'all') return null;
  return counts.counts[group] + extra;
}

export interface SearchSourceTabsProps {
  groups: readonly SearchGroupId[];
  selected: SearchGroupId;
  counts: SearchCounts | null;
  /** Online-only Drive matches, added to the Drive count once Google answered this query. */
  driveExtra: number;
  onSelect(group: SearchGroupId): void;
}

export function SearchSourceTabs({
  groups,
  selected,
  counts,
  driveExtra,
  onSelect,
}: SearchSourceTabsProps): JSX.Element {
  const tabs = SEARCH_GROUPS.filter((group) => groups.includes(group.id)).map((tab) => {
    const count = tabCount(counts, tab.id, tab.id === 'drive' ? driveExtra : 0);
    const capped = tab.id !== 'all' && counts?.capped[tab.id] === true;
    return {
      id: tab.id,
      label: tab.label,
      testId: `search-tab-${tab.id}`,
      countTestId: `search-tab-count-${tab.id}`,
      count:
        count === null ? null : (
          <>
            {counts?.indexing ? (
              <>
                <span aria-hidden="true">≥ </span>
                <span className="brief-visually-hidden">at least </span>
              </>
            ) : null}
            {count}
            {capped ? '+' : ''}
            <span className="brief-visually-hidden">{capped ? ' or more' : ''} keyword matches</span>
          </>
        ),
    };
  });
  return (
    <div className="search-tabs">
      <ScopeTabs
        label="Sources"
        tabs={tabs}
        selected={selected}
        onSelect={onSelect}
        idPrefix="search-tab"
        controls="search-results"
        describedBy="search-tabs-note"
        className="search-tabs__list"
        tabClassName="search-tabs__tab"
        activeClassName="search-tabs__tab--active"
        testId="search-tabs"
      />
      <p
        id="search-tabs-note"
        className={counts?.indexing ? 'search-tabs__note' : 'brief-visually-hidden'}
        data-testid="search-tabs-note"
      >
        {counts?.indexing ? 'Source counts may increase while the index updates' : 'Source counts show keyword matches'}
      </p>
    </div>
  );
}
