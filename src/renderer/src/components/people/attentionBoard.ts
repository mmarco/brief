/**
 * The pure rules of People › Attention rules › People and groups and of All contacts › Groups
 * (restructure-people-three-tabs D3-D5): where each card goes, what its origin permits, and the text that reports a
 * saved change. Levels and precedence come from the database owners; nothing here decides a level.
 */
import {
  ATTENTION_LABELS,
  ATTENTION_LEVELS,
  type AttentionBucket,
  type AttentionGroupRow,
  type AttentionGroupsView,
  type AttentionLevel,
  type AttentionSources,
} from '../../../../shared/web/attention';

export type BoardCardKind = 'favorites' | 'everyone' | 'unknown' | 'services' | 'local' | 'imported';
export interface BoardCard {
  key: string;
  kind: BoardCardKind;
  name: string;
  count: number;
  level: AttentionLevel;
  /** The source and account, or "Your group": only when another Group has the same name. */
  label?: string;
  can: { addMember: boolean; removeMember: boolean; rename: boolean; remove: boolean };
  row: AttentionGroupRow;
}

const BUILT_IN: Record<string, { kind: BoardCardKind; name: string; order: number }> = {
  favorites: { kind: 'favorites', name: 'Favorites', order: 0 },
  everyone: { kind: 'everyone', name: 'Everyone else you know', order: 1 },
  unknown: { kind: 'unknown', name: 'Unknown', order: 2 },
  services: { kind: 'services', name: 'Services', order: 3 },
};
const SOURCE_NAMES: Record<string, string> = {
  'google-contacts': 'Google Contacts',
  'apple-contacts': 'Apple Contacts',
};
const NOTHING = { addMember: false, removeMember: false, rename: false, remove: false };

export function cardKind(row: AttentionGroupRow): BoardCardKind {
  return BUILT_IN[row.id]?.kind ?? (row.origin === 'imported' ? 'imported' : 'local');
}

/** Each level's cards: built-in sets first, then local Groups in rank order, then imported Groups, as read. */
export function boardColumns(view: AttentionGroupsView): Record<AttentionLevel, BoardCard[]> {
  const named = view.rows.filter((row) => !BUILT_IN[row.id]);
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const row of named) {
    const key = row.name.toLocaleLowerCase();
    if (seen.has(key)) repeated.add(key);
    seen.add(key);
  }
  const card = (row: AttentionGroupRow): BoardCard => {
    const kind = cardKind(row);
    const label = repeated.has(row.name.toLocaleLowerCase())
      ? kind === 'imported'
        ? [SOURCE_NAMES[row.source ?? ''] ?? 'Imported', row.accountKey].filter(Boolean).join(' · ')
        : 'Your group'
      : undefined;
    return {
      key: row.id,
      kind,
      name: BUILT_IN[row.id]?.name ?? row.name,
      count: row.count,
      level: row.level,
      ...(label ? { label } : {}),
      can:
        kind === 'local'
          ? { addMember: true, removeMember: true, rename: true, remove: true }
          : kind === 'favorites'
            ? { addMember: true, removeMember: true, rename: false, remove: false }
            : NOTHING,
      row,
    };
  };
  const builtIn = view.rows
    .filter((row) => BUILT_IN[row.id])
    .sort((a, b) => BUILT_IN[a.id]!.order - BUILT_IN[b.id]!.order);
  const ordered = [
    ...builtIn,
    ...named.filter((row) => row.origin !== 'imported'),
    ...named.filter((row) => row.origin === 'imported'),
  ].map(card);
  return Object.fromEntries(
    ATTENTION_LEVELS.map((level) => [level, ordered.filter((entry) => entry.level === level)]),
  ) as Record<AttentionLevel, BoardCard[]>;
}

const people = (n: number): string => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;

/** "9 people · your group", or the source for an imported Group with its provider and unresolved counts. */
export function groupFacts(row: AttentionGroupRow): string {
  if (row.origin !== 'imported') return `${people(row.count)} · your group`;
  return [
    people(row.count),
    `from ${SOURCE_NAMES[row.source ?? ''] ?? 'a source'}, members managed there`,
    typeof row.memberTotal === 'number' && row.memberTotal !== row.count
      ? `${row.memberTotal.toLocaleString()} at the source`
      : null,
    row.unresolvedCount ? `${row.unresolvedCount.toLocaleString()} not matched to a Contact` : null,
    row.incomplete ? 'membership can be incomplete' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** "Always · 1 person handled differently". */
export function groupAttentionText(row: AttentionGroupRow): string {
  return row.exceptions
    ? `${ATTENTION_LABELS[row.level]} · ${people(row.exceptions)} handled differently`
    : ATTENTION_LABELS[row.level];
}

export type BoardChange =
  | { target: 'contact'; id: string; name: string; before: AttentionLevel | null; after: AttentionLevel | null }
  | { target: 'group'; id: string; name: string; before: AttentionLevel; after: AttentionLevel };

export const SECTION_NAMES: Record<AttentionBucket, string> = {
  attention: 'Needs your attention',
  'caught-up': 'For your information',
  muted: 'Muted by rule',
};

/** What a saved change did, in one line with no pronoun; the moved messages when the preview knows them. */
export function changeNotice(
  change: BoardChange,
  moved: { count: number; to: AttentionBucket | null; minimum: boolean } | null,
): string {
  const what =
    change.target === 'group'
      ? `${change.name} is moved to ${ATTENTION_LABELS[change.after]}.`
      : change.after === null
        ? `${change.name} follows the group rules again.`
        : `${change.name} is set to ${ATTENTION_LABELS[change.after]}.`;
  if (!moved?.count) return what;
  const count = `${moved.minimum ? 'At least ' : ''}${moved.count.toLocaleString()} ${moved.count === 1 ? 'message' : 'messages'} from this week`;
  return `${what} ${count} ${moved.to ? `moved to ${SECTION_NAMES[moved.to]}` : 'changed section'}.`;
}

/**
 * What Manage attention shows for a Contact: a temporary record in the column of the current level with the two
 * other levels, the existing row when the Contact has a personal choice, or nothing for a Contact that is gone.
 */
export function temporaryRecord(
  sources: AttentionSources | null,
): { level: AttentionLevel; others: [AttentionLevel, AttentionLevel] } | 'existing' | 'missing' {
  if (!sources) return 'missing';
  if (sources.rows[0]?.source.kind === 'personal') return 'existing';
  return {
    level: sources.level,
    others: ATTENTION_LEVELS.filter((level) => level !== sources.level) as [AttentionLevel, AttentionLevel],
  };
}
