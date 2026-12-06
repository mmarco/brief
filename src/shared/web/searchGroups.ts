/**
 * The source tabs on the Search page (add-search-source-filters): the ONE
 * owner of which sources each tab searches. Main scopes the engine and the
 * person leg with them and sums keyword-match counts into them; the renderer
 * labels the tabs and keeps the chosen one in the address (`&in=<id>`).
 * Contact cards belong to no tab: All folds them into Contacts. Slack's
 * profile cards share the `slack` kind with its messages (D117); the engine
 * and the counts leave them out of a tab (src/db/cardRecords.ts).
 */
import { isDescriptorSource, SOURCE_DESCRIPTORS, SOURCE_DESCRIPTOR_KINDS, type SourceKind } from './sourceDescriptors';

type Source = SourceKind;

const GROUPS = [
  { id: 'all', label: 'All' },
  { id: 'mail', label: 'Mail' },
  { id: 'messages', label: 'Messages' },
  { id: 'calendar', label: 'Calendar' },
  { id: 'notes', label: 'Notes' },
  { id: 'drive', label: 'Drive' },
] as const;
export const SEARCH_GROUPS = GROUPS.map((group) => ({
  ...group,
  sources:
    group.id === 'all'
      ? null
      : SOURCE_DESCRIPTOR_KINDS.filter((source) => SOURCE_DESCRIPTORS[source].searchGroup === group.id).sort(
          (a, b) => (SOURCE_DESCRIPTORS[a].searchPosition ?? 0) - (SOURCE_DESCRIPTORS[b].searchPosition ?? 0),
        ),
}));

export type SearchGroupId = (typeof GROUPS)[number]['id'];
export const SEARCH_GROUP_IDS = SEARCH_GROUPS.map((group) => group.id) as [SearchGroupId, ...SearchGroupId[]];

export function isSearchGroupId(value: unknown): value is SearchGroupId {
  return typeof value === 'string' && (SEARCH_GROUP_IDS as readonly string[]).includes(value);
}

/** The sources a tab searches, or null for All (no scope). */
export function groupSources(id: SearchGroupId): readonly Source[] | null {
  return SEARCH_GROUPS.find((group) => group.id === id)?.sources ?? null;
}

/** The tab a source's records are counted under, or null for a contact card. */
export function groupOfSource(source: string): SourceGroupId | null {
  return isDescriptorSource(source) ? SOURCE_DESCRIPTORS[source].searchGroup : null;
}

/** A tab other than All: the ones that carry a count. */
export type SourceGroupId = Exclude<SearchGroupId, 'all'>;

/** `brief:searchCounts`: keyword-match records per tab; a `capped` tab reads "N+"; lower bounds while `indexing`. */
export interface SearchCounts {
  counts: Record<SourceGroupId, number>;
  capped: Record<SourceGroupId, boolean>;
  indexing: boolean;
}

/** Sums per-source-kind counts into the tabs; a tab is capped when any of its sources is. Contact cards count under none. */
export function countsByGroup(
  byKind: Partial<Record<string, number>>,
  cappedKinds: readonly string[] = [],
): Pick<SearchCounts, 'counts' | 'capped'> {
  const ids = SEARCH_GROUPS.flatMap((group) => (group.sources ? [group.id as SourceGroupId] : []));
  const counts = Object.fromEntries(ids.map((id) => [id, 0])) as Record<SourceGroupId, number>;
  const capped = Object.fromEntries(ids.map((id) => [id, false])) as Record<SourceGroupId, boolean>;
  for (const [kind, n] of Object.entries(byKind)) {
    const group = groupOfSource(kind);
    if (group && n) counts[group] += n;
  }
  for (const kind of cappedKinds) {
    const group = groupOfSource(kind);
    if (group) capped[group] = true;
  }
  return { counts, capped };
}
