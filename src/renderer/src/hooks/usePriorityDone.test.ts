// @vitest-environment jsdom
// Value: protects=the done counts and done lists of Needs your attention (add-inbox-priorities D8, task 6.4; spec "Each
// group counts its done conversations"): the counts and the priorities are read as one pair for the section's scope,
// an older pair never replaces a newer one, the counts re-read on `attention-done` and `priorities`, a group's done
// conversations are read only when its list is open and through every page, a re-read keeps an open list open with its
// rows, and a count that drops to 0 closes its list; fails_when=a count shows under the text of another snapshot, the
// done rows are read up front, a re-read closes a list or empties it while it reads, or another change kind re-reads
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from '../lib/brief.js';
import { ALWAYS_RANK, usePriorityDone } from './usePriorityDone';
import type {
  InboxConversationPage,
  InboxConversationRow,
  InboxLocalChange,
  InboxPriorityDoneCount,
  InboxPriorityDoneRequest,
  InboxPriorityDoneScope,
} from '../../../shared/web/inboxConversations';
import type { Priority, PrioritiesView } from '../../../shared/web/types/priorities';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const priority = (id: string, text: string, groupPosition: number | null, today = false): Priority => ({
  id,
  quadrant: 1,
  rank: 0,
  text,
  textUpdatedAt: 1,
  todayMarkedAt: today ? 5 : null,
  groupPosition,
});
const doneRow = (key: string): InboxConversationRow => ({
  key,
  conversation: { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: key } },
  representative: {
    id: `r-${key}`,
    source: 'gmail',
    accountId: 'G',
    title: key,
    preview: key,
    timestamp: 1,
    context: 'personal',
  },
  targetId: `t-${key}`,
  targetUnread: false,
  messageCount: 1,
  unreadCount: 0,
  stars: [],
  starred: false,
  priorityGroup: null,
});
const page = (rows: InboxConversationRow[], nextCursor: string | null = null): InboxConversationPage => ({
  rows,
  nextCursor,
  generation: 'g',
  conversationCount: rows.length,
  messageCount: rows.length,
});

let host: HTMLDivElement, root: Root;
let inboxChanged: ((change: InboxLocalChange) => void) | undefined;
let counts: InboxPriorityDoneCount[];
let view: PrioritiesView;
let listCounts: ReturnType<typeof vi.fn>, listPriorities: ReturnType<typeof vi.fn>, listDone: ReturnType<typeof vi.fn>;
let seen: ReturnType<typeof usePriorityDone>;
const change = (kind: InboxLocalChange['kind']): InboxLocalChange => ({ sequence: 1, kind, accountIds: [] });
const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await act(async () => {});
};

beforeEach(() => {
  inboxChanged = undefined;
  counts = [
    { groupId: 'p-ship', count: 2 },
    { groupId: 'always', count: 1 },
  ];
  view = {
    priorities: [
      priority('p-hire', 'Hire a platform lead', 0, true),
      priority('p-ship', 'Ship the release', 1),
      priority('p-later', 'Sort the photos', null),
    ],
    dayPrompt: false,
  };
  listCounts = vi.fn(async () => counts);
  listPriorities = vi.fn(async () => view);
  listDone = vi.fn(async (request: InboxPriorityDoneRequest) => page([doneRow(`${request.groupId}-1`)]));
  setBriefForTests({
    listPriorityDoneCounts: listCounts,
    listPriorities,
    listPriorityDoneConversations: listDone,
    onInboxLocalChanged: (cb: (change: InboxLocalChange) => void) => ((inboxChanged = cb), () => undefined),
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

function Probe({
  scope,
  enabled,
  generation,
}: {
  scope: InboxPriorityDoneScope;
  enabled: boolean;
  generation?: string | null | undefined;
}): null {
  seen = usePriorityDone(scope, enabled, generation);
  return null;
}
async function show(
  scope: InboxPriorityDoneScope = { source: 'gmail' },
  enabled = true,
  generation?: string | null,
): Promise<void> {
  await act(async () => root.render(React.createElement(Probe, { scope, enabled, generation })));
  await flush();
}

// Value: protects=review B-I2, inbox-attention "Policy, Contact, ... and Done mark changes SHALL refresh affected
// lists/counts" and inbox-priorities "The count and the done list SHALL follow the same ... All/Unread selection":
// sequence A (under Unread, a done row read in the reader moves the generation; the count follows the list) and
// sequence B (a mute of a done conversation moves the generation; the count and the open list drop it);
// fails_when=the pair re-reads only on attention-done and priorities; why_new=final review
it('re-reads the pair and every open list when the attention section accepts a new generation', async () => {
  // Sequence A: under Unread a group shows "2 done"; one of its rows is opened, so read, and leaves the Unread count.
  listDone.mockImplementation(async () => page([doneRow('s-1'), doneRow('s-2')]));
  await show({ source: 'gmail', unread: true }, true, 'g1');
  await act(async () => seen.toggle('p-ship'));
  await flush();
  expect([seen.countOf('p-ship'), seen.rowsOf('p-ship').length]).toEqual([2, 2]);
  counts = [{ groupId: 'p-ship', count: 1 }];
  listDone.mockImplementation(async () => page([doneRow('s-2')]));
  await show({ source: 'gmail', unread: true }, true, 'g2');
  expect(listCounts).toHaveBeenCalledTimes(2);
  expect(seen.countOf('p-ship')).toBe(1);
  await act(async () => seen.toggle('p-ship'));
  await act(async () => seen.toggle('p-ship'));
  await flush();
  expect(seen.rowsOf('p-ship').map((row) => row.key)).toEqual(['s-2']);
  expect(seen.countOf('p-ship')).toBe(1);
});

it('drops a muted done conversation from the count and the open list on the new generation', async () => {
  // Sequence B: the open list of "2 done"; the user mutes one of them (an `attention-conversation` change).
  listDone.mockImplementation(async () => page([doneRow('s-1'), doneRow('s-2')]));
  await show({ source: 'gmail' }, true, 'g1');
  await act(async () => seen.toggle('p-ship'));
  await flush();
  counts = [{ groupId: 'p-ship', count: 1 }];
  listDone.mockImplementation(async () => page([doneRow('s-2')]));
  await act(async () => inboxChanged?.(change('attention-conversation')));
  await show({ source: 'gmail' }, true, 'g2');
  expect(seen.countOf('p-ship')).toBe(1);
  expect(seen.isOpen('p-ship')).toBe(true);
  expect(seen.rowsOf('p-ship').map((row) => row.key)).toEqual(['s-2']);
});

it('reads nothing more for the first generation or the same generation', async () => {
  await show({ source: 'gmail' }, true, null);
  await show({ source: 'gmail' }, true, 'g1');
  await show({ source: 'gmail' }, true, 'g1');
  expect(listCounts).toHaveBeenCalledTimes(1);
});

it('joins the counts with the priorities of the same read, in rank order, and drops a count with no active priority', async () => {
  counts = [
    { groupId: 'p-hire', count: 1 },
    { groupId: 'p-later', count: 4 },
    { groupId: 'p-ship', count: 2 },
    { groupId: 'always', count: 3 },
  ];
  await show({ source: 'gmail', unread: true });
  expect(listCounts).toHaveBeenCalledWith({ source: 'gmail', unread: true });
  expect(listPriorities).toHaveBeenCalledTimes(1);
  expect(seen.groups).toEqual([
    { group: { id: 'p-hire', text: 'Hire a platform lead', today: true }, rank: 0, count: 1 },
    { group: { id: 'p-ship', text: 'Ship the release', today: false }, rank: 1, count: 2 },
    { group: { id: 'always' }, rank: ALWAYS_RANK, count: 3 },
  ]);
  expect([seen.countOf('p-ship'), seen.countOf('p-later'), seen.countOf('nothing')]).toEqual([2, 0, 0]);
  expect([seen.rankOf('p-hire'), seen.rankOf('p-ship'), seen.rankOf('always'), seen.rankOf('p-later')]).toEqual([
    0,
    1,
    ALWAYS_RANK,
    null,
  ]);
  // No done rows are read before a list is opened.
  expect(listDone).not.toHaveBeenCalled();
});

it('drops an older pair that lands after a newer refresh started', async () => {
  await show();
  let releaseOld!: () => void;
  const old = new Promise<void>((resolve) => (releaseOld = resolve));
  listCounts.mockImplementationOnce(async () => (await old, [{ groupId: 'p-ship', count: 9 }]));
  await act(async () => inboxChanged?.(change('attention-done')));
  // A newer refresh: the Ship priority now has a Today mark and 3 done.
  counts = [{ groupId: 'p-ship', count: 3 }];
  view = { ...view, priorities: [priority('p-ship', 'Ship the release', 0, true)] };
  await act(async () => inboxChanged?.(change('priorities')));
  await flush();
  releaseOld();
  await flush();
  expect(seen.groups).toEqual([{ group: { id: 'p-ship', text: 'Ship the release', today: true }, rank: 0, count: 3 }]);
});

it('re-reads on attention-done and priorities, never on another kind, and reads a new scope at once', async () => {
  await show();
  expect(listCounts).toHaveBeenCalledTimes(1);
  for (const kind of ['stars', 'attention-conversation'] as const) await act(async () => inboxChanged?.(change(kind)));
  await flush();
  expect(listCounts).toHaveBeenCalledTimes(1);
  await act(async () => inboxChanged?.(change('attention-done')));
  await act(async () => inboxChanged?.(change('priorities')));
  await flush();
  expect(listCounts).toHaveBeenCalledTimes(3);
  expect(listPriorities).toHaveBeenCalledTimes(3);
  await show({ group: 'email' });
  expect(listCounts).toHaveBeenLastCalledWith({ group: 'email' });
});

it('reads nothing while it is off', async () => {
  await show({ source: 'gmail' }, false);
  expect(listCounts).not.toHaveBeenCalled();
  expect(seen.groups).toEqual([]);
});

it("opens a group's done list on toggle, reads every page of it, and hides it on a second toggle", async () => {
  listDone.mockImplementation(async (request: InboxPriorityDoneRequest) =>
    request.cursor ? page([doneRow('s-3')]) : page([doneRow('s-1'), doneRow('s-2')], 'after-2'),
  );
  await show({ source: 'gmail' });
  expect(seen.isOpen('p-ship')).toBe(false);
  await act(async () => seen.toggle('p-ship'));
  await flush();
  expect(seen.isOpen('p-ship')).toBe(true);
  expect(listDone.mock.calls.map(([request]) => request)).toEqual([
    { source: 'gmail', groupId: 'p-ship', limit: 50 },
    { source: 'gmail', groupId: 'p-ship', limit: 50, cursor: 'after-2' },
  ]);
  expect(seen.rowsOf('p-ship').map((row) => row.key)).toEqual(['s-1', 's-2', 's-3']);
  await act(async () => seen.toggle('p-ship'));
  expect(seen.isOpen('p-ship')).toBe(false);
  expect(listDone).toHaveBeenCalledTimes(2);
});

it('a re-read keeps an open list open with its rows until the new rows land', async () => {
  await show();
  await act(async () => seen.toggle('always'));
  await flush();
  expect(seen.rowsOf('always').map((row) => row.key)).toEqual(['always-1']);
  let release!: () => void;
  const late = new Promise<void>((resolve) => (release = resolve));
  listDone.mockImplementationOnce(async () => (await late, page([doneRow('always-2')])));
  await act(async () => inboxChanged?.(change('attention-done')));
  await flush();
  expect(seen.isOpen('always')).toBe(true);
  expect(seen.rowsOf('always').map((row) => row.key)).toEqual(['always-1']);
  release();
  await flush();
  expect(seen.rowsOf('always').map((row) => row.key)).toEqual(['always-2']);
});

it('a count that drops to 0 removes the group and closes its list', async () => {
  await show();
  await act(async () => seen.toggle('p-ship'));
  await flush();
  counts = [{ groupId: 'always', count: 1 }];
  await act(async () => inboxChanged?.(change('attention-done')));
  await flush();
  expect(seen.countOf('p-ship')).toBe(0);
  expect(seen.isOpen('p-ship')).toBe(false);
  expect(seen.rowsOf('p-ship')).toEqual([]);
  // A later count for the group does not reopen it.
  counts = [{ groupId: 'p-ship', count: 1 }];
  await act(async () => inboxChanged?.(change('attention-done')));
  await flush();
  expect(seen.isOpen('p-ship')).toBe(false);
});

// Value: protects=review Important 1: under development StrictMode the effects run, clean up and run again with no
// render in between, and the answers of the second run still land; fails_when=the unmount guard stays off after the
// replayed cleanup, so the counts never show; why_new=6.4 fix round 1
it('shows the counts under StrictMode effect replay', async () => {
  await act(async () =>
    root.render(
      React.createElement(
        React.StrictMode,
        null,
        React.createElement(Probe, { scope: { source: 'gmail' }, enabled: true }),
      ),
    ),
  );
  await flush();
  expect(seen.groups.map(({ group }) => group.id)).toEqual(['p-ship', 'always']);
  await act(async () => seen.toggle('always'));
  await flush();
  expect(seen.rowsOf('always').map((row) => row.key)).toEqual(['always-1']);
});

// Value: protects=review Important 2: a done list whose read fails says so and can read again, and stays open; a
// re-read that fails keeps the rows it showed and says so; fails_when=a failed read leaves an open list with no rows,
// no error and no way to retry; why_new=6.4 fix round 1
it('a failed done-list read sets an error that Retry clears, and the list stays open', async () => {
  await show();
  listDone.mockRejectedValueOnce(new Error('reader offline'));
  await act(async () => seen.toggle('p-ship'));
  await flush();
  expect(seen.isOpen('p-ship')).toBe(true);
  expect(seen.errorOf('p-ship')).toBe(true);
  expect(seen.rowsOf('p-ship')).toEqual([]);
  await act(async () => seen.retry('p-ship'));
  await flush();
  expect(seen.errorOf('p-ship')).toBe(false);
  expect(seen.rowsOf('p-ship').map((row) => row.key)).toEqual(['p-ship-1']);
  // A failed re-read keeps the rows it showed, with the error.
  listDone.mockRejectedValueOnce(new Error('reader offline'));
  await act(async () => inboxChanged?.(change('attention-done')));
  await flush();
  expect(seen.errorOf('p-ship')).toBe(true);
  expect(seen.rowsOf('p-ship').map((row) => row.key)).toEqual(['p-ship-1']);
  expect(seen.isOpen('p-ship')).toBe(true);
});

// Value: protects=the pair's failure rule: a failed background read keeps the last shown counts and reads again on the
// next change; fails_when=the counts vanish or the next change reads nothing; why_new=6.4 fix round 1
it('a failed pair keeps the last counts and reads again on the next change', async () => {
  await show();
  listCounts.mockRejectedValueOnce(new Error('reader offline'));
  await act(async () => inboxChanged?.(change('attention-done')));
  await flush();
  expect(seen.groups.map(({ group }) => group.id)).toEqual(['p-ship', 'always']);
  counts = [{ groupId: 'always', count: 5 }];
  await act(async () => inboxChanged?.(change('attention-done')));
  await flush();
  expect(seen.groups).toEqual([{ group: { id: 'always' }, rank: ALWAYS_RANK, count: 5 }]);
});

// Value: protects=the open lists belong to their scope (review small item 3): a new scope starts with every list
// hidden, and going back to the earlier scope does not bring its open list back; fails_when=a list opened under one
// source shows again after a round trip through another; why_new=6.4 fix round 1
it('a new scope hides every list, and the earlier scope does not reopen its list', async () => {
  await show({ source: 'gmail' });
  await act(async () => seen.toggle('always'));
  await flush();
  expect(seen.isOpen('always')).toBe(true);
  await show({ group: 'email' });
  expect(seen.isOpen('always')).toBe(false);
  await show({ source: 'gmail' });
  expect(seen.isOpen('always')).toBe(false);
});

// Value: protects=fix round 2: a failed list keeps its error while a re-read runs, so the alert is not removed and
// announced again on each change; it clears only when a read succeeds; a Retry in flight starts no second read;
// fails_when=a read clears the error when it starts, or a second Retry sends a parallel read; why_new=6.4 fix round 2
it('a failed list keeps its error while a re-read runs, and a Retry in flight sends no second read', async () => {
  await show();
  listDone.mockRejectedValueOnce(new Error('reader offline'));
  await act(async () => seen.toggle('always'));
  await flush();
  expect(seen.errorOf('always')).toBe(true);
  let release!: () => void;
  const late = new Promise<void>((resolve) => (release = resolve));
  listDone.mockImplementationOnce(async () => (await late, page([doneRow('always-1')])));
  const before = listDone.mock.calls.length;
  await act(async () => seen.retry('always'));
  await flush();
  expect(seen.errorOf('always')).toBe(true);
  expect(seen.readingOf('always')).toBe(true);
  await act(async () => seen.retry('always'));
  await flush();
  expect(listDone.mock.calls.length).toBe(before + 1);
  release();
  await flush();
  expect(seen.errorOf('always')).toBe(false);
  expect(seen.readingOf('always')).toBe(false);
  expect(seen.rowsOf('always').map((row) => row.key)).toEqual(['always-1']);
});
