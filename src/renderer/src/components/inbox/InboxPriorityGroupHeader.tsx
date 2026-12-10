/**
 * A priority group's subheader in Needs your attention (add-inbox-priorities D11; inbox-priorities "Needs your
 * attention is grouped by priority"): a quiet 30 px band above the group's first row that shows the priority's text on
 * one line, cut with an ellipsis, with the full text in its title. A group with a Today mark starts with "Today:", and
 * the group of waiting conversations that match no active priority says "Always".
 *
 * The band is a heading one level under the section's own (h2), so a screen-reader user moves between groups by
 * heading. It is not focusable and is not a button. When the group has a done count, the band has its own li. Otherwise the page draws it in its first li, above
 * that row's own box (`.brief-inbox__item`), so the list's item count stays the count of conversations and the row's
 * positioned parts and hover rules never reach the band.
 */
import { createContext, useContext, useId, type ReactNode } from 'react';
import type { InboxPriorityGroup } from '../../../../shared/web/inboxConversations';
import { Button } from '../ui/button';

/** The group heading describes the done toggle. */
const GroupTitle = createContext<string | undefined>(undefined);

/**
 * The group row `index` starts, or null: a subheader shows where `priorityGroup.id` changes between consecutive rows
 * of the shown page. The first row of a page always names its group, also when the group began on the page before:
 * the list shows one page at a time. Rows with no group (matching off, or no active priority) never start one.
 */
export function priorityGroupStart(
  rows: readonly { priorityGroup?: InboxPriorityGroup | null }[],
  index: number,
): InboxPriorityGroup | null {
  const group = rows[index]?.priorityGroup ?? null;
  if (!group) return null;
  const before = index > 0 ? rows[index - 1]?.priorityGroup : null;
  return before?.id === group.id ? null : group;
}

/** Where the done-only groups of the shown page go: before waiting row `index`, or after the last waiting row. */
export interface DoneOnlyPlacement<G> {
  before: ReadonlyMap<number, G[]>;
  end: G[];
}

/**
 * The place of each group that has done conversations and no waiting row on the shown page (add-inbox-priorities 6.4,
 * scenario "Only done conversations left"). The list shows one page at a time, so a group shows on one page only:
 * - When a waiting row with a known, greater rank is on the page, the group shows just before the first such row, if
 *   the page is the first page or the page's first row with a known rank has a lower rank. Otherwise it belongs to an
 *   earlier page and does not show here.
 * - When no waiting row on the page has a greater rank, the group shows after the last waiting row, on the last page
 *   only. With no waiting row at all, every group shows there, in rank order.
 * `rowRanks` holds the rank of each shown waiting row's group, or null when it is unknown (no group, as with matching
 * off, or a group that is not in the priorities snapshot); such a row keeps its place and decides nothing.
 * `groups` comes in rank order.
 */
export function placeDoneOnlyGroups<G extends { rank: number }>(
  rowRanks: readonly (number | null)[],
  groups: readonly G[],
  page: { first: boolean; last: boolean },
): DoneOnlyPlacement<G> {
  const before = new Map<number, G[]>(),
    end: G[] = [];
  const firstKnown = rowRanks.find((rank): rank is number => rank !== null);
  for (const group of groups) {
    const index = rowRanks.findIndex((rank) => rank !== null && rank > group.rank);
    if (index >= 0) {
      if (page.first || (firstKnown !== undefined && firstKnown < group.rank))
        before.set(index, [...(before.get(index) ?? []), group]);
    } else if (page.last) end.push(group);
  }
  return { before, end };
}

/** The group heading describes the toggle. When expanded, it controls the done rows below the band. */
export function InboxPriorityDoneButton({
  count,
  expanded,
  groupId,
  controls,
  onToggle,
}: {
  count: number;
  expanded: boolean;
  /** The group it counts, so the page can find the button again (`data-done-group`). */
  groupId?: string | undefined;
  controls?: string | undefined;
  onToggle(): void;
}): JSX.Element {
  const titleId = useContext(GroupTitle);
  return (
    <Button
      variant="ghost"
      className="brief-inbox__group-done"
      data-testid="inbox-priority-done"
      data-done-group={groupId}
      aria-expanded={expanded}
      {...(controls ? { 'aria-controls': controls } : {})}
      aria-describedby={titleId}
      onClick={onToggle}
    >
      {expanded ? 'Hide done items' : 'Show done items'} ({count.toLocaleString()})
    </Button>
  );
}

const TODAY_PREFIX = 'Today:';

export function InboxPriorityGroupHeader({
  group,
  trailing,
  unreadCount,
}: {
  group: InboxPriorityGroup;
  /** Drawn at the band's end, outside the heading: the group's count and toggle (`InboxPriorityDoneButton`). */
  trailing?: ReactNode;
  unreadCount?: number;
}): JSX.Element {
  const priority = 'text' in group ? group : null;
  // One set of parts draws the label and its title, so the two never differ.
  const prefix = priority?.today ? TODAY_PREFIX : null;
  const text = priority ? priority.text : 'Always';
  const titleId = useId();
  return (
    <div
      className={`brief-inbox__group-head${priority ? '' : ' brief-inbox__group-head--always'}`}
      data-testid="inbox-priority-group"
    >
      <h3 id={titleId} tabIndex={-1} className="brief-inbox__group-title" title={prefix ? `${prefix} ${text}` : text}>
        {prefix ? prefix + ' ' : ''}
        {text}
      </h3>
      <div className="brief-inbox__group-details">
        {unreadCount !== undefined ? (
          <span
            className="brief-inbox__group-count"
            aria-label={`${unreadCount} unread conversations`}
            title={`${unreadCount} unread conversations`}
          >
            {unreadCount.toLocaleString()}
          </span>
        ) : null}
        <GroupTitle.Provider value={titleId}>{trailing}</GroupTitle.Provider>
      </div>
    </div>
  );
}
