// @vitest-environment jsdom
/**
 * A priority group's subheader in Needs your attention (add-inbox-priorities D11, inbox-priorities "Needs your
 * attention is grouped by priority"): where a group starts, and what its quiet band says.
 */
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { InboxPriorityGroup } from '../../../../shared/web/inboxConversations';
import {
  InboxPriorityDoneButton,
  InboxPriorityGroupHeader,
  placeDoneOnlyGroups,
  priorityGroupStart,
} from './InboxPriorityGroupHeader';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const hire: InboxPriorityGroup = { id: 'p-hire', text: 'Hire a platform lead', today: true };
const ship: InboxPriorityGroup = { id: 'p-ship', text: 'Ship the release', today: false };
const always: InboxPriorityGroup = { id: 'always' };
const rows = (...groups: (InboxPriorityGroup | null)[]) => groups.map((priorityGroup) => ({ priorityGroup }));
/** The subheaders a list draws, in order: one per row that starts a group. */
const starts = (list: readonly { priorityGroup?: InboxPriorityGroup | null }[]) =>
  list.flatMap((_, i) => {
    const group = priorityGroupStart(list, i);
    return group ? [[i, group.id]] : [];
  });

function show(group: InboxPriorityGroup, trailing?: React.ReactNode): HTMLElement {
  act(() => root.render(React.createElement(InboxPriorityGroupHeader, { group, ...(trailing ? { trailing } : {}) })));
  return container.querySelector<HTMLElement>('[data-testid="inbox-priority-group"]')!;
}

// Value: protects=scenario "Group order": a subheader shows where the group changes between rows, the Today group
// first and the Always group last, as main orders them; fails_when=a subheader repeats inside a group, one is missed at
// a change, or the Always group draws no subheader; why_new=add-inbox-priorities 6.3
it('Group order: a subheader starts each group where priorityGroup.id changes, Always last', () => {
  expect(starts(rows(hire, hire, ship, always, always))).toEqual([
    [0, 'p-hire'],
    [2, 'p-ship'],
    [3, 'always'],
  ]);
});

// Value: protects=scenario "Two active priorities": main lists a conversation once, under its first group, so the
// renderer draws one subheader per group and one row per conversation; fails_when=a group's subheader shows twice;
// why_new=add-inbox-priorities 6.3
it('Two active priorities: each group shows one subheader over its rows', () => {
  const list = rows(hire, ship, ship, always);
  expect(starts(list).map(([, id]) => id)).toEqual(['p-hire', 'p-ship', 'always']);
});

// Value: protects=scenario "Oldest first": the Sort orders rows inside a group, never the groups, so the subheaders keep
// their order; fails_when=the subheaders follow the rows' dates; why_new=add-inbox-priorities 6.3
it('Oldest first: the groups keep their order whatever the order inside them', () => {
  expect(starts(rows(hire, hire, ship, ship, always)).map(([, id]) => id)).toEqual(['p-hire', 'p-ship', 'always']);
});

// Value: protects=scenario "A page boundary inside a group": a page that opens inside a group names that group once at
// its top and no other group twice; fails_when=the page's first rows have no subheader, or the group repeats;
// why_new=add-inbox-priorities 6.3
it('A page boundary inside a group: the next page names the continuing group once, at its top', () => {
  expect(starts(rows(ship, ship, always))).toEqual([
    [0, 'p-ship'],
    [2, 'always'],
  ]);
});

// Value: protects="When matching is off or no priority is active, Needs your attention SHALL show no priority
// subheader": rows with no group draw the list as before; fails_when=a null row draws a subheader; why_new=6.3
it('shows no subheader when every row has no priority group', () => {
  expect(starts(rows(null, null, null))).toEqual([]);
  expect(starts([{}, {}])).toEqual([]);
});

// Value: protects="The subheader of a priority with a Today mark SHALL start with 'Today:'", the one-line text with its
// full text reachable, and the heading level under the section's h2; fails_when=the prefix changes, the title loses the
// full text, or the band becomes focusable; why_new=add-inbox-priorities 6.3
it('a Today group starts with "Today:" and keeps its full text in the title', () => {
  const head = show(hire);
  const heading = head.querySelector('h3')!;
  expect(heading.textContent).toBe('Today: Hire a platform lead');
  expect(heading.getAttribute('title')).toBe('Today: Hire a platform lead');
  expect(head.querySelector('.brief-inbox__group-today')?.textContent).toBe('Today:');
  expect(head.querySelector('button, [tabindex], a')).toBeNull();
});

it('a group with no Today mark shows its text only, and the Always group says "Always"', () => {
  expect(show(ship).querySelector('h3')!.textContent).toBe('Ship the release');
  expect(container.querySelector('.brief-inbox__group-today')).toBeNull();
  const head = show(always);
  expect(head.querySelector('h3')!.textContent).toBe('Always');
  expect(head.classList.contains('brief-inbox__group-head--always')).toBe(true);
});

// Value: protects=the seam for task 6.4: the band's end holds what the page passes, outside the heading, and nothing by
// default; fails_when=a trailing control lands in the heading's name, or an empty slot draws; why_new=6.3
it('draws a trailing slot after the heading only when one is passed', () => {
  expect(show(ship).children).toHaveLength(1);
  const head = show(ship, React.createElement('button', { type: 'button' }, '2 done'));
  expect(head.querySelector('h3')!.textContent).toBe('Ship the release');
  expect(head.lastElementChild?.textContent).toBe('2 done');
});

it('is a quiet one-line band cut with an ellipsis', () => {
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8');
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('}', at));
  };
  // Exactly 30px in every case (follow-up 1): a fixed border box, so the title's line box never sets the height. The
  // title is centered in the 25px under a 4px top inset, so it sits 1.5px below the middle, as the mock places it.
  const head = rule('.brief-inbox__group-head');
  for (const part of [
    'box-sizing: border-box;',
    'height: 30px;',
    'align-items: center;',
    'padding: var(--brief-space-1) 22px 0 20px;',
    'border-bottom: 1px solid var(--brief-outline);',
  ])
    expect(head, part).toContain(part);
  expect(head).not.toContain('min-height');
  const title = rule('.brief-inbox__group-title');
  expect(title).toContain('white-space: nowrap;');
  expect(title).toContain('text-overflow: ellipsis;');
});

// Value: protects=review Important 1 and fix round 2: every Inbox list item is `li > .brief-inbox__item`, so every row
// rule targets the row's own box and none targets a row placed straight in the li, and no rule styles the band as part
// of the box; fails_when=a row rule keys on `li > .brief-inbox__row` again (the row would lose its padding and borders)
// or the band is styled through the box; why_new=6.3 fix rounds 1 and 2
it('styles every row through its own box, never through the li or the band', () => {
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ');
  expect(
    css.match(/\.brief-inbox__list > li > :where\(\.brief-inbox__item\) > (?:button)?\.brief-inbox__row/g),
  ).toHaveLength(10);
  expect(css).not.toMatch(/\.brief-inbox__list > li > (?:button)?\.brief-inbox__row/);
  expect(css).not.toMatch(/\.brief-inbox__item[^{}]*\.brief-inbox__group-/);
});

// ─── Done counts (add-inbox-priorities 6.4) ──────────────────────────────────────────────────────────────────────────
const ALWAYS = Number.MAX_SAFE_INTEGER;
const d = (id: string, rank: number) => ({ id, rank });
/** Where each done-only group shows: before waiting row `i`, at the page's end, or nowhere. */
const placed = (
  ranks: readonly (number | null)[],
  groups: { id: string; rank: number }[],
  first: boolean,
  last: boolean,
) => {
  const { before, end } = placeDoneOnlyGroups(ranks, groups, { first, last });
  return {
    before: [...before].map(([index, list]) => [index, list.map((g) => g.id)]),
    end: end.map((g) => g.id),
  };
};

// Value: protects=the approved placement rule for a group with done conversations and no waiting row on the shown page
// (scenario "Only done conversations left"): on the first page it shows just before the first waiting row of a later
// group; fails_when=it shows after that row, at the end, or not at all; why_new=add-inbox-priorities 6.4
it('first page: a done-only group shows just before the first waiting row of a later group', () => {
  expect(placed([1, 1, 3, ALWAYS], [d('p0', 0), d('p2', 2)], true, false)).toEqual({
    before: [
      [0, ['p0']],
      [2, ['p2']],
    ],
    end: [],
  });
});

// Value: protects=the placement rule on a middle page: a group whose rank falls inside the page shows there; one whose
// rank is before the page's first row belongs to an earlier page and one after its last row to a later page, so neither
// shows twice; fails_when=a done-only group shows on two pages, or on a page it does not belong to; why_new=6.4
it('middle page: a done-only group shows only when its rank falls inside the page', () => {
  expect(placed([2, 2, 4], [d('p1', 1), d('p3', 3), d('p5', 5)], false, false)).toEqual({
    before: [[2, ['p3']]],
    end: [],
  });
});

// Value: protects=the placement rule on the last page: a group ranked after every waiting row, Always included, shows
// after the last waiting row; fails_when=it is lost or shows before a row; why_new=6.4
it('last page: a done-only group ranked after every waiting row shows at the end, Always last', () => {
  expect(placed([4, 4], [d('p6', 6), d('always', ALWAYS)], false, true)).toEqual({
    before: [],
    end: ['p6', 'always'],
  });
});

// Value: protects=the placement rule with no waiting row: every done-only group shows, in rank order; fails_when=a group
// is lost or the order changes; why_new=6.4
it('no waiting row: every done-only group shows, in rank order', () => {
  expect(placed([], [d('p0', 0), d('p2', 2), d('always', ALWAYS)], true, true)).toEqual({
    before: [],
    end: ['p0', 'p2', 'always'],
  });
});

// Value: protects=a waiting row whose group is not in the priorities snapshot (a refresh in between) keeps its place, and
// a done-only group is placed only against rows whose rank is known; fails_when=an unknown rank counts as greater or
// smaller than the group's; why_new=6.4 controller ruling
it('unknown rank: a waiting row with no known rank is skipped in the comparison', () => {
  expect(placed([0, null, 2], [d('p1', 1)], true, false)).toEqual({ before: [[2, ['p1']]], end: [] });
  // On a later page the first row with a known rank decides whether the group belongs to an earlier page.
  expect(placed([null, 3], [d('p1', 1), d('p2', 2)], false, true)).toEqual({ before: [], end: [] });
  expect(placed([null, 1], [d('p2', 2)], false, false)).toEqual({ before: [], end: [] });
  expect(placed([null, null], [d('p2', 2)], false, true)).toEqual({ before: [], end: ['p2'] });
});

// Value: protects="When matching is off or no priority is active ... the Always subheader SHALL show only when its done
// count is greater than 0": the rows carry no group, so the Always group shows after them on the last page only;
// fails_when=it shows on another page or before a row; why_new=6.4
it('matching off: the Always group shows after the waiting rows on the last page only', () => {
  const rows3 = [null, null, null];
  expect(placed(rows3, [d('always', ALWAYS)], true, true)).toEqual({ before: [], end: ['always'] });
  expect(placed(rows3, [d('always', ALWAYS)], true, false)).toEqual({ before: [], end: [] });
});

// Value: protects=the "N done" button (spec "Each group counts its done conversations", controller resolution): a real
// disclosure with both action labels, aria-expanded, and aria-controls naming the done rows it shows while they show;
// fails_when=the text changes, the state is not exposed, or aria-controls names rows that are not drawn; why_new=6.4
it('the done toggle names its action and exposes whether its rows show', () => {
  let toggled = 0;
  const onToggle = () => toggled++;
  const head = show(ship, React.createElement(InboxPriorityDoneButton, { count: 3, expanded: false, onToggle }));
  const button = head.querySelector<HTMLButtonElement>('button[data-testid="inbox-priority-done"]')!;
  expect(button.textContent).toBe('Show done items (3)');
  expect(button.type).toBe('button');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(button.hasAttribute('aria-controls')).toBe(false);
  expect(head.querySelector('h3')!.textContent).toBe('Ship the release');
  act(() => button.click());
  expect(toggled).toBe(1);
  const open = show(
    ship,
    React.createElement(InboxPriorityDoneButton, { count: 1, expanded: true, controls: 'r-1 r-2', onToggle }),
  ).querySelector('button')!;
  expect(open.textContent).toBe('Hide done items (1)');
  expect(open.getAttribute('aria-expanded')).toBe('true');
  expect(open.getAttribute('aria-controls')).toBe('r-1 r-2');
});

// Value: protects=review B-M1: the done button's description names its group; fails_when=the button has no description or points to
// another band's heading; why_new=final review
it('the done button is described by its band heading', () => {
  const head = show(
    ship,
    React.createElement(InboxPriorityDoneButton, { count: 3, expanded: false, onToggle: () => undefined }),
  );
  const button = head.querySelector<HTMLButtonElement>('button[data-testid="inbox-priority-done"]')!;
  const heading = head.querySelector('h3')!;
  expect(heading.id).not.toBe('');
  expect(button.getAttribute('aria-describedby')).toBe(heading.id);
  expect(button.textContent).toBe('Show done items (3)');
});

// Value: protects=the done button sits at the band's right end inside the fixed 30px band (its 24px fits the 25px under
// the top inset, so it needs no negative margin), as the mock (no box, small muted underlined text, Ink while open);
// fails_when=the button needs the band to grow, or takes the shared control's box; why_new=6.4, 6.3 follow-up 1
it('the done button sits at the band end with no box and keeps the band at 30px', () => {
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8');
  const at = css.indexOf('.brief-theme .brief-inbox__group-done.brief-inbox__group-done {');
  expect(at).toBeGreaterThan(-1);
  const rule = css.slice(at, css.indexOf('}', at));
  for (const part of ['min-height: 24px;', 'margin: 0;', 'background: transparent;', 'text-decoration: underline;'])
    expect(rule).toContain(part);
});

// Value: protects=follow-up 2: the keyboard focus ring of "N done" is inset, so it stays inside the 30px band (the
// button spans 4.5 to 28.5px) and a filled row under the band cannot cover it; fails_when=the ring is drawn outside the
// button again, or loses the Focus token; why_new=6.3 follow-up 2
it('draws the done button focus ring inside the button, with the Focus token', () => {
  const css = readFileSync('src/renderer/src/styles/inbox.css', 'utf8');
  const at = css.indexOf('.brief-theme .brief-inbox__group-done:focus-visible {');
  expect(at).toBeGreaterThan(-1);
  const rule = css.slice(at, css.indexOf('}', at));
  expect(rule).toContain('outline: 2px solid var(--brief-focus);');
  expect(rule).toContain('outline-offset: -2px;');
});
