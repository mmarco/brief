// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { setBriefForTests } from './brief';
import { READ_STATE_CHANGED } from './useInboxFilterCounts';
import {
  WARM_DEBOUNCE_MS,
  WARM_FIRST_DELAY_MS,
  WARM_MAX_WAIT_MS,
  inboxWarmCountKey,
  inboxWarmKey,
  useWarmPages,
  warmPages,
} from './warmPages';
import type {
  InboxConversationPage,
  InboxConversationRequest,
  InboxConversationRow,
  InboxSourceChoice,
  InboxLocalChange,
} from '../../../shared/web/inboxConversations';
import type { InspectionItem } from '../../../shared/web/sourceInspection';
import type { SourceDataChange } from '../../../shared/web/sourceDataChange';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ALL = inboxWarmKey({ mode: 'standard', unread: false });
const UNREAD = inboxWarmKey({ mode: 'standard', unread: true });
const ALL_SOURCES: InboxSourceChoice = { kind: 'all' };
/** A full round: 1 Prioritized read and 1 Standard read, for All and for Unread. */
const ROUND = 8;
const ATTENTION = inboxWarmKey({
  mode: 'prioritized',
  unread: false,
  sort: 'newest',
  priorityWindow: 'first',
  bucket: 'attention',
});
const CAUGHT_UP = inboxWarmCountKey({ mode: 'prioritized', unread: false, sort: 'newest', bucket: 'caught-up' });
const MUTED = inboxWarmCountKey({ mode: 'prioritized', unread: false, sort: 'newest', bucket: 'muted' });
const isStandardAll = (request: InboxConversationRequest): boolean => request.mode === 'standard' && !request.unread;

function row(key: string, accountId = 'G'): InboxConversationRow {
  return {
    key,
    targetId: `${key}-t`,
    targetUnread: true,
    unreadCount: 1,
    messageCount: 1,
    conversation: { source: 'gmail', accountId, identity: { kind: 'native', id: key } },
    representative: { id: `${key}-t` } as InspectionItem,
    stars: [],
    starred: false,
    priorityGroup: null,
  };
}
function inboxPage(rows: InboxConversationRow[]): InboxConversationPage {
  return { rows, nextCursor: null, generation: 'g1', conversationCount: rows.length, messageCount: rows.length };
}

let root: Root | undefined;
let host: HTMLDivElement;
let localChanged: ((change: InboxLocalChange) => void) | undefined;
let sourceChanged: ((change: SourceDataChange) => void) | undefined;
let listInbox: ReturnType<typeof vi.fn<(request: InboxConversationRequest) => Promise<InboxConversationPage>>>;

beforeEach(() => {
  vi.useFakeTimers();
  warmPages.clear();
  sourceChanged = undefined;
  listInbox = vi.fn((request: InboxConversationRequest) =>
    Promise.resolve(inboxPage([row(request.unread ? 'u1' : 'a1')])),
  );
  setBriefForTests({
    listInboxConversations: (request: InboxConversationRequest) => listInbox(request),
    onInboxLocalChanged: (callback: (change: InboxLocalChange) => void) => {
      localChanged = callback;
      return () => {
        localChanged = undefined;
      };
    },
    onSourceDataChanged: (callback: (change: SourceDataChange) => void) => {
      sourceChanged = callback;
      return () => {
        sourceChanged = undefined;
      };
    },
  });
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  setBriefForTests(null);
  warmPages.clear();
  vi.useRealTimers();
});

type WarmSelection = Parameters<typeof useWarmPages>[0];
function Probe(input: WarmSelection): null {
  useWarmPages(input);
  return null;
}
/** Renders the same root again with the new choice, as a choice change in the provider does. */
async function mount(
  choice: InboxSourceChoice = ALL_SOURCES,
  loaded = true,
  options: Partial<WarmSelection> = {},
): Promise<void> {
  if (!root) {
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(React.createElement(Probe, { choice, loaded, ...options })));
}
const standardReads = (): InboxConversationRequest[] =>
  listInbox.mock.calls.map(([request]) => request).filter((request) => request.mode === 'standard');
const flush = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
async function advance(ms: number): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
  await flush();
}
const burst = async (times = 1): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < times; i += 1) window.dispatchEvent(new Event(READ_STATE_CHANGED));
  });
};

test('keys follow the exact request', () => {
  expect(inboxWarmKey({ mode: 'standard', unread: false })).not.toBe(inboxWarmKey({ mode: 'standard', unread: true }));
  expect(inboxWarmKey({ unread: false })).toBe(inboxWarmKey({ mode: 'standard', unread: false }));
});

test('prepared Inbox pages and counts are distinct by date bounds and Favorites', () => {
  const first = { dateBounds: { from: 100, before: 200 } };
  const second = { dateBounds: { from: 100, before: 300 } };
  for (const key of [inboxWarmKey, inboxWarmCountKey]) {
    expect(new Set([key({}), key(first), key(second), key({ ...first, favorites: true })]).size).toBe(4);
  }
});

// Value: protects=a sorted list never opens on another order's warm page 1 (harmonize-inbox-view-controls 7.2);
// fails_when=Oldest first draws the warmed Newest first page, or the warmer's Newest page misses an explicit `newest`;
// why_new=harmonize-inbox-view-controls 7.2
test('keys tell the orders apart, with no order read as Newest first', () => {
  const newest = inboxWarmKey({ mode: 'standard', unread: false });
  expect(inboxWarmKey({ mode: 'standard', unread: false, sort: 'newest' })).toBe(newest);
  expect(inboxWarmKey({ mode: 'standard', unread: false, sort: 'oldest' })).not.toBe(newest);
  expect(inboxWarmKey({ mode: 'standard', unread: false, sort: 'unread' })).not.toBe(
    inboxWarmKey({ mode: 'standard', unread: false, sort: 'oldest' }),
  );
});

// Value: protects=a filtered list never opens on the warmer's unfiltered page 1 (harmonize-inbox-view-controls D5,
// D6); fails_when=People or Attachments is not part of the warm key; why_new=9.1
test('keys tell the People and Attachments filters apart', () => {
  const all = inboxWarmKey({ mode: 'standard', unread: false });
  const attachments = inboxWarmKey({ mode: 'standard', unread: false, attachments: true });
  expect(attachments).not.toBe(all);
  expect(inboxWarmKey({ mode: 'standard', unread: false, contactId: 'c1' })).not.toBe(all);
  expect(inboxWarmKey({ mode: 'standard', unread: false, contactId: 'c1', attachments: true })).not.toBe(attachments);
});

test('keys tell the source choices apart', () => {
  const all = inboxWarmKey({ mode: 'standard', unread: false });
  expect(inboxWarmKey({ mode: 'standard', unread: false, group: 'email' })).not.toBe(all);
  expect(inboxWarmKey({ mode: 'standard', unread: false, group: 'email' })).not.toBe(
    inboxWarmKey({ mode: 'standard', unread: false, group: 'messaging' }),
  );
});

test('the first fill reads All and Unread once, about a second after mounting', async () => {
  await mount();
  expect(listInbox).not.toHaveBeenCalled();
  await advance(WARM_FIRST_DELAY_MS);
  expect(listInbox.mock.calls.map(([request]) => request)).toEqual([
    ...[false, true].flatMap((unread) =>
      ['attention', 'caught-up', 'muted'].map((bucket) => ({
        mode: 'prioritized',
        unread,
        sort: 'newest',
        bucket,
        ...(bucket === 'attention' ? { priorityWindow: 'first', limit: 25 } : { countsOnly: true, limit: 1 }),
      })),
    ),
    { mode: 'standard', unread: false, sort: 'newest', limit: 25 },
    { mode: 'standard', unread: true, sort: 'newest', limit: 25 },
  ]);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['a1']);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(UNREAD)?.items.map((r) => r.key)).toEqual(['u1']);
});

test('the fill reads All and Unread for the saved choice and nothing for Chat', async () => {
  await mount({ kind: 'group', group: 'email' });
  await advance(WARM_FIRST_DELAY_MS);
  expect(standardReads()).toEqual([
    { mode: 'standard', unread: false, group: 'email', sort: 'newest', limit: 25 },
    { mode: 'standard', unread: true, group: 'email', sort: 'newest', limit: 25 },
  ]);
  expect(warmPages.get(inboxWarmKey({ mode: 'standard', unread: false }))).toBeUndefined();
  expect(
    warmPages.get<InboxConversationRow, InboxConversationPage>(
      inboxWarmKey({ mode: 'standard', unread: false, group: 'email' }),
    )?.items[0]?.key,
  ).toBe('a1');
});

test('a choice change re-warms under the new keys and never stores one choice under another', async () => {
  await mount({ kind: 'all' });
  await advance(WARM_FIRST_DELAY_MS);
  listInbox.mockClear();
  await mount({ kind: 'source', source: 'gmail', accountId: 'G' });
  await advance(WARM_DEBOUNCE_MS);
  expect(listInbox).toHaveBeenCalledWith({
    mode: 'standard',
    unread: true,
    source: 'gmail',
    accountId: 'G',
    sort: 'newest',
    limit: 25,
  });
  expect(
    warmPages.get<InboxConversationRow, InboxConversationPage>(
      inboxWarmKey({ mode: 'standard', unread: true, source: 'gmail', accountId: 'G' }),
    )?.items[0]?.key,
  ).toBe('u1');
});

test('a source choice without an account warms every account of that source', async () => {
  await mount({ kind: 'source', source: 'slack', accountId: null });
  await advance(WARM_FIRST_DELAY_MS);
  expect(standardReads()).toEqual([
    { mode: 'standard', unread: false, source: 'slack', sort: 'newest', limit: 25 },
    { mode: 'standard', unread: true, source: 'slack', sort: 'newest', limit: 25 },
  ]);
});

test('nothing is warmed before the saved choice is known, then only the saved choice', async () => {
  await mount({ kind: 'all' }, false);
  await advance(WARM_FIRST_DELAY_MS + WARM_MAX_WAIT_MS);
  expect(listInbox).not.toHaveBeenCalled();
  await mount({ kind: 'group', group: 'messaging' }, true);
  await advance(WARM_DEBOUNCE_MS);
  expect(standardReads()).toEqual([
    { mode: 'standard', unread: false, group: 'messaging', sort: 'newest', limit: 25 },
    { mode: 'standard', unread: true, group: 'messaging', sort: 'newest', limit: 25 },
  ]);
  expect(warmPages.get(ALL)).toBeUndefined();
});

test('a burst of read choices reads each key once more', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  await burst(3);
  await advance(WARM_DEBOUNCE_MS);
  expect(listInbox).toHaveBeenCalledTimes(2 * ROUND);
});

test('a held key is neither read nor written until released', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  const stored = warmPages.get(ALL);
  const release = warmPages.hold(ALL);
  expect(warmPages.isHeld(ALL)).toBe(true);
  listInbox.mockImplementation((request) => Promise.resolve(inboxPage([row(request.unread ? 'u2' : 'a2')])));
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(
    standardReads()
      .slice(2)
      .map((request) => request.unread),
  ).toEqual([true]);
  expect(warmPages.get(ALL)).toBe(stored);
  release();
  expect(warmPages.isHeld(ALL)).toBe(false);
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['a2']);
});

test('a key held while its read is in flight keeps the list page', async () => {
  let resolve!: (page: InboxConversationPage) => void;
  listInbox.mockImplementation((request) =>
    isStandardAll(request) ? new Promise((done) => (resolve = done)) : Promise.resolve(inboxPage([])),
  );
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  const release = warmPages.hold(ALL);
  await act(async () => resolve(inboxPage([row('late')])));
  await flush();
  expect(warmPages.get(ALL)).toBeUndefined();
  release();
});

// Value: protects=the reader worker never queues overlapping rounds during an import (D3); fails_when=a trigger during
// a round starts a second round, or the newer state is never read; why_new=warm-prioritized-inbox-open 2.2
test('a round runs alone and 1 follow-up reads the newer state', async () => {
  const replies: Array<(page: InboxConversationPage) => void> = [];
  listInbox.mockImplementation(() => new Promise((done) => replies.push(done)));
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  expect(listInbox).toHaveBeenCalledTimes(ROUND);
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(listInbox).toHaveBeenCalledTimes(ROUND);
  listInbox.mockImplementation(() => Promise.resolve(inboxPage([row('newer')])));
  await act(async () => replies.forEach((reply) => reply(inboxPage([row('older')]))));
  await flush();
  expect(listInbox).toHaveBeenCalledTimes(2 * ROUND);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['newer']);
  await advance(WARM_MAX_WAIT_MS);
  expect(listInbox).toHaveBeenCalledTimes(2 * ROUND);
});

// Value: protects=1 failed read costs only its own view (spec: Prepared read fails); fails_when=a rejection loses the
// other replies or stops later rounds; why_new=warm-prioritized-inbox-open 2.2
test('a failed read leaves the rest of the round stored', async () => {
  listInbox.mockImplementation((request) =>
    request.bucket === 'attention' && !request.unread
      ? Promise.reject(new Error('reader restarting'))
      : Promise.resolve(inboxPage([row('a1')])),
  );
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.get(ATTENTION)).toBeUndefined();
  expect(warmPages.getCounts(CAUGHT_UP)).toBeDefined();
  expect(warmPages.getCounts(MUTED)).toBeDefined();
  expect(warmPages.get(ALL)).toBeDefined();
  listInbox.mockImplementation(() => Promise.resolve(inboxPage([row('a2')])));
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get(ATTENTION)).toBeDefined();
});

// Value: protects=one source choice's page or count never shows under another (spec: Source choice changes);
// fails_when=a reply from before the change is stored; why_new=warm-prioritized-inbox-open 2.2
test('a choice change during a round discards its replies', async () => {
  const replies: Array<(page: InboxConversationPage) => void> = [];
  listInbox.mockImplementation(() => new Promise((done) => replies.push(done)));
  await mount({ kind: 'group', group: 'email' });
  await advance(WARM_FIRST_DELAY_MS);
  await mount({ kind: 'group', group: 'messaging' });
  await act(async () => replies.forEach((reply) => reply(inboxPage([row('old')]))));
  await flush();
  expect(
    warmPages.get(
      inboxWarmKey({
        mode: 'prioritized',
        unread: false,
        group: 'email',
        priorityWindow: 'first',
        bucket: 'attention',
      }),
    ),
  ).toBe(undefined);
  expect(
    warmPages.getCounts(
      inboxWarmCountKey({ mode: 'prioritized', unread: false, group: 'email', sort: 'newest', bucket: 'muted' }),
    ),
  ).toBeUndefined();
});

// Value: protects=the headings of a new source choice are complete on its first open (spec: Source choice changes);
// fails_when=the old counts stay, or the new choice has none; why_new=warm-prioritized-inbox-open 2.3
test('a new source choice prepares its own counts', async () => {
  const count = (group: 'email' | 'messaging') =>
    inboxWarmCountKey({
      mode: 'prioritized',
      unread: true,
      group,
      sort: 'newest',
      priorityWindow: 'first',
      bucket: 'attention',
    });
  await mount({ kind: 'group', group: 'email' });
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.getCounts(count('email'))).toBeDefined();
  await mount({ kind: 'group', group: 'messaging' });
  expect(warmPages.getCounts(count('email'))).toBeUndefined();
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.getCounts(count('messaging'))).toBeDefined();
});

// Value: protects=the first Inbox open during the launch round leaves the views prepared; fails_when=the discarded
// round is never read again; why_new=warm-prioritized-inbox-open review finding 3
test('a round discarded by the first coverage is read again', async () => {
  const replies: Array<(page: InboxConversationPage) => void> = [];
  listInbox.mockImplementation(() => new Promise((done) => replies.push(done)));
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  await act(async () => warmPages.keepOnly(new Set(['G'])));
  await advance(WARM_DEBOUNCE_MS);
  listInbox.mockImplementation(() => Promise.resolve(inboxPage([row('after')])));
  await act(async () => replies.forEach((reply) => reply(inboxPage([row('before')]))));
  await flush();
  expect(listInbox).toHaveBeenCalledTimes(2 * ROUND);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['after']);
  expect(warmPages.getCounts(MUTED)).toBeDefined();
});

// Value: protects=only the views the warmer refreshes may open from memory (spec: A view that was not prepared);
// fails_when=the prepared views are unknown to the store; why_new=warm-prioritized-inbox-open review finding 2
test('the prepared views are the pages of the saved source choice', async () => {
  const email = (mode: 'standard' | 'prioritized', bucket?: 'attention' | 'muted') =>
    inboxWarmKey({
      mode,
      unread: false,
      sort: 'newest',
      group: 'email',
      ...(bucket ? { bucket } : {}),
      ...(bucket === 'attention' ? { priorityWindow: 'first' } : {}),
    });
  await mount({ kind: 'group', group: 'email' });
  expect(warmPages.isPrepared(email('standard'))).toBe(true);
  expect(warmPages.isPrepared(email('prioritized', 'attention'))).toBe(true);
  expect(warmPages.isPrepared(email('prioritized', 'muted'))).toBe(false);
  await mount({ kind: 'group', group: 'messaging' });
  expect(warmPages.isPrepared(email('standard'))).toBe(false);
});

// Value: protects=a limit-1 count never seeds a section with a 1-row page (D2); fails_when=counts share the page store;
// why_new=warm-prioritized-inbox-open 2.1
test('counts are kept apart from pages', () => {
  const scope = { mode: 'prioritized', unread: false, sort: 'newest', bucket: 'muted' } as const;
  const counts = inboxPage([row('only')]);
  warmPages.setCounts(inboxWarmCountKey(scope), counts);
  expect(warmPages.get(inboxWarmKey(scope))).toBeUndefined();
  expect(warmPages.getCounts(inboxWarmCountKey(scope))).toBe(counts);
  expect(warmPages.getCounts(inboxWarmKey(scope))).toBeUndefined();
});

// Value: protects=no heading shows a total that includes a removed account (D6); fails_when=a removal keeps a count
// because it names no accounts; why_new=warm-prioritized-inbox-open 2.1
test('any account removal drops every prepared count', () => {
  warmPages.setCounts(MUTED, inboxPage([]));
  warmPages.dropAccounts(['unrelated']);
  expect(warmPages.getCounts(MUTED)).toBeUndefined();
});

// Value: protects=every other way a count goes out of date (D6); fails_when=one of these paths keeps a count;
// why_new=warm-prioritized-inbox-open 2.1
test('dropAll, keepOnly with a lost account and keepInbox drop prepared counts', () => {
  warmPages.setCounts(MUTED, inboxPage([]));
  warmPages.dropAll();
  expect(warmPages.getCounts(MUTED)).toBeUndefined();
  warmPages.keepOnly(new Set(['A', 'B']));
  warmPages.setCounts(MUTED, inboxPage([]));
  warmPages.keepOnly(new Set(['A', 'B', 'C']));
  expect(warmPages.getCounts(MUTED)).toBeDefined();
  warmPages.keepOnly(new Set(['A']));
  expect(warmPages.getCounts(MUTED)).toBeUndefined();
  warmPages.setCounts(MUTED, inboxPage([]));
  warmPages.keepInbox(new Set());
  expect(warmPages.getCounts(MUTED)).toBeUndefined();
});

/** Starts the first fill with the All read left in flight; returns its resolver. */
async function pendingAll(): Promise<(page: InboxConversationPage) => void> {
  let resolve!: (page: InboxConversationPage) => void;
  listInbox.mockImplementation((request) =>
    isStandardAll(request) ? new Promise((done) => (resolve = done)) : Promise.resolve(inboxPage([])),
  );
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  return resolve;
}
const late = async (resolve: (page: InboxConversationPage) => void): Promise<void> => {
  await act(async () => resolve(inboxPage([row('late', 'G')])));
  await flush();
};

test('a read in flight when its account is dropped never restores the page', async () => {
  const resolve = await pendingAll();
  warmPages.dropAccounts(['G']);
  await late(resolve);
  expect(warmPages.get(ALL)).toBeUndefined();
});

test('a read in flight when coverage removes its account never restores the page', async () => {
  const resolve = await pendingAll();
  warmPages.keepOnly(new Set(['other']));
  await late(resolve);
  expect(warmPages.get(ALL)).toBeUndefined();
});

test('a coverage refresh that removes no account lets a read in flight land', async () => {
  warmPages.keepOnly(new Set(['G']));
  const resolve = await pendingAll();
  warmPages.keepOnly(new Set(['G', 'H']));
  await late(resolve);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['late']);
});

test('a read in flight when a list takes the key never overwrites the page the list wrote', async () => {
  const resolve = await pendingAll();
  const release = warmPages.hold(ALL);
  warmPages.set(ALL, { items: [row('list', 'G')], nextCursor: null }, ['G']);
  release();
  await late(resolve);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['list']);
});

test('a failed read leaves the key empty and throws nothing', async () => {
  listInbox.mockImplementation(() => Promise.reject(new Error('reader down')));
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.get(ALL)).toBeUndefined();
  expect(warmPages.get(UNREAD)).toBeUndefined();
});

// Value: protects=a sidebar click during an import still opens from a warm page (spec: Open Inbox during an import); fails_when=an ordinary change drops the page; why_new=D6 reverses D3 for ordinary changes; seam=none
test('an ordinary source change keeps the pages and refreshes them after the burst', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  await act(async () => sourceChanged?.({ accountId: 'G', sequence: 1 }));
  expect(warmPages.get(ALL)).toBeDefined();
  expect(warmPages.get(UNREAD)).toBeDefined();
  listInbox.mockImplementation((request) => Promise.resolve(inboxPage([row(request.unread ? 'u2' : 'a2')])));
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['a2']);
});

// Value: protects=a read in flight when an ordinary change lands still stores (it is newer than the kept page); fails_when=the change discards it; why_new=D6; seam=none
test('a read in flight when an ordinary change lands still stores its page', async () => {
  const resolve = await pendingAll();
  await act(async () => sourceChanged?.({ accountId: 'G', sequence: 1 }));
  await late(resolve);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['late']);
});

// Value: protects=a removed account's rows never show from a warm page (spec: Account deleted while Inbox is closed); fails_when=a removal keeps the page or a reply in flight restores it; why_new=D6; seam=none
test('a removal drops the pages holding its account and discards a read in flight', async () => {
  const resolve = await pendingAll();
  await act(async () => sourceChanged?.({ accountId: 'G', sequence: 1, removal: true }));
  await late(resolve);
  expect(warmPages.get(ALL)).toBeUndefined();
});

// Value: protects=a removed account's rows never draw from a page already stored (spec: Account deleted while Inbox is closed); fails_when=a removal keeps a stored page until the refill replaces it; why_new=final review F4 (the in-flight case alone left stored pages unguarded); seam=none
test('a removal drops stored pages holding its account at once, before any re-read', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.get(ALL)).toBeDefined();
  expect(warmPages.get(UNREAD)).toBeDefined();
  await act(async () => sourceChanged?.({ accountId: 'G', sequence: 1, removal: true }));
  expect(warmPages.get(ALL)).toBeUndefined();
  expect(warmPages.get(UNREAD)).toBeUndefined();
});

// Main sends change notices up to every 150 ms while an import runs; a purely trailing debounce never fired.
test('changes every 150 ms for 10 s still fill at least every 3 s, the launch fill included', async () => {
  const start = Date.now(),
    fills: number[] = [];
  listInbox.mockImplementation((request) => {
    if (isStandardAll(request)) fills.push(Date.now() - start);
    return Promise.resolve(inboxPage([row(request.unread ? 'u1' : 'a1')]));
  });
  await mount();
  for (let t = 150; t <= 10_000; t += 150) {
    await act(async () => sourceChanged?.({ accountId: 'G', sequence: t }));
    await advance(150);
  }
  expect(fills.length).toBeGreaterThanOrEqual(3);
  expect(fills[0]).toBeLessThanOrEqual(WARM_MAX_WAIT_MS);
  for (let i = 1; i < fills.length; i += 1) expect(fills[i]! - fills[i - 1]!).toBeLessThanOrEqual(WARM_MAX_WAIT_MS);
  expect(10_000 - fills[fills.length - 1]!).toBeLessThanOrEqual(WARM_MAX_WAIT_MS);
});

test('a quiet burst still fills one debounce after its last trigger', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  await burst();
  await advance(WARM_DEBOUNCE_MS - 1);
  expect(listInbox).toHaveBeenCalledTimes(ROUND);
  await advance(1);
  expect(listInbox).toHaveBeenCalledTimes(2 * ROUND);
});

test('dropAll drops every page, discards a read in flight and keeps holds', async () => {
  const resolve = await pendingAll();
  expect(warmPages.get(UNREAD)).toBeDefined();
  const release = warmPages.hold(UNREAD);
  warmPages.dropAll();
  expect([warmPages.get(ALL), warmPages.get(UNREAD)]).toEqual([undefined, undefined]);
  // A read started before the drop answers after it and stores nothing.
  await late(resolve);
  expect(warmPages.get(ALL)).toBeUndefined();
  expect(warmPages.isHeld(UNREAD)).toBe(true);
  release();
  expect(warmPages.isHeld(UNREAD)).toBe(false);
});

test('while a Disconnect runs no warm read starts or lands, and a fill after it stores normally', async () => {
  const resolve = await pendingAll();
  const calls = listInbox.mock.calls.length;
  const resume = warmPages.pause();
  expect([warmPages.get(ALL), warmPages.get(UNREAD)]).toEqual([undefined, undefined]);
  // The scheduled fill fires during the slow Disconnect: nothing is read, and the old read's reply is dropped.
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  await late(resolve);
  expect(listInbox.mock.calls.length).toBe(calls);
  expect([warmPages.get(ALL), warmPages.get(UNREAD)]).toEqual([undefined, undefined]);
  resume();
  listInbox.mockImplementation((request) => Promise.resolve(inboxPage([row(request.unread ? 'u3' : 'a3')])));
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(ALL)?.items.map((r) => r.key)).toEqual(['a3']);
  expect(warmPages.get(UNREAD)).toBeDefined();
});

test('a fill skipped while a Disconnect ran is scheduled again when it settles', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  const calls = listInbox.mock.calls.length;
  const resume = warmPages.pause();
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(listInbox.mock.calls.length).toBe(calls);
  await act(async () => resume());
  // No change notice or focus follows: the resume alone brings the pages back.
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get(ALL)).toBeDefined();
  expect(warmPages.get(UNREAD)).toBeDefined();
});

test('a read started before a Disconnect and answering after it settles stores nothing', async () => {
  const resolve = await pendingAll();
  warmPages.pause()();
  await late(resolve);
  expect(warmPages.get(ALL)).toBeUndefined();
});

test('nested pauses resume only on the last release, and a release counts once', async () => {
  await mount();
  const first = warmPages.pause(),
    second = warmPages.pause();
  first();
  first();
  await advance(WARM_FIRST_DELAY_MS);
  expect(listInbox).not.toHaveBeenCalled();
  expect(warmPages.isPaused()).toBe(true);
  second();
  expect(warmPages.isPaused()).toBe(false);
  await burst();
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get(ALL)).toBeDefined();
});

test('keepOnly drops a page holding an account no longer shown', () => {
  warmPages.set(ALL, { items: [row('g', 'G')], nextCursor: null }, ['G']);
  warmPages.keepOnly(new Set(['other']));
  expect(warmPages.get(ALL)).toBeUndefined();
});

test('a page of two accounts stays while both are shown and leaves when either is removed', () => {
  warmPages.set(ALL, { items: [row('a', 'A'), row('b', 'B')], nextCursor: null }, ['A', 'B']);
  warmPages.keepOnly(new Set(['A', 'B']));
  expect(warmPages.get(ALL)).toBeDefined();
  warmPages.keepOnly(new Set(['A']));
  expect(warmPages.get(ALL)).toBeUndefined();
});

test('nothing reaches browser storage', async () => {
  await mount();
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.get(ALL)).toBeDefined();
  // Node's own (flagless, undefined) `localStorage` global shadows jsdom's, so read the DOM's.
  const dom = (globalThis as unknown as { jsdom: { window: Window } }).jsdom.window;
  expect([dom.localStorage.length, dom.sessionStorage.length]).toEqual([0, 0]);
});

test('re-rendering with the same choice reads nothing more', async () => {
  await mount({ kind: 'group', group: 'email' });
  await advance(WARM_FIRST_DELAY_MS);
  await mount({ kind: 'group', group: 'email' });
  await advance(WARM_DEBOUNCE_MS + WARM_MAX_WAIT_MS);
  expect(listInbox).toHaveBeenCalledTimes(ROUND);
});

// Two lists are kept warm (paged-lists): a choice change drops the previous choice's pages, so switching back never
// opens one that stopped refreshing. A list on screen keeps its own key.
test('a choice change drops the previous choice pages, keeps a held one, and a late old-choice reply stores nothing', async () => {
  const emailAll = inboxWarmKey({ mode: 'standard', unread: false, group: 'email' }),
    emailUnread = inboxWarmKey({ mode: 'standard', unread: true, group: 'email' }),
    gmailOnly = inboxWarmKey({ mode: 'standard', unread: false, source: 'gmail', accountId: 'G' });
  let late!: (page: InboxConversationPage) => void;
  listInbox.mockImplementation((request) =>
    isStandardAll(request) ? new Promise((done) => (late = done)) : Promise.resolve(inboxPage([row('u1')])),
  );
  await mount({ kind: 'group', group: 'email' });
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.get(emailUnread)).toBeDefined();
  // A list page the user opened under another scope, still on screen.
  warmPages.set(gmailOnly, { items: [row('g')], nextCursor: null }, ['G']);
  const release = warmPages.hold(gmailOnly);
  listInbox.mockImplementation((request) => Promise.resolve(inboxPage([row(request.unread ? 'm-u' : 'm-a')])));
  await mount({ kind: 'group', group: 'messaging' });
  expect(warmPages.get(emailUnread)).toBeUndefined();
  expect(warmPages.get(gmailOnly)).toBeDefined();
  await act(async () => late(inboxPage([row('old')])));
  await flush();
  expect(warmPages.get(emailAll)).toBeUndefined();
  await advance(WARM_DEBOUNCE_MS);
  expect(
    warmPages.get<InboxConversationRow, InboxConversationPage>(
      inboxWarmKey({ mode: 'standard', unread: true, group: 'messaging' }),
    )?.items[0]?.key,
  ).toBe('m-u');
  release();
});

test('warm pages use the current mode dates and explicit order, and a priority edit invalidates only its grouping', async () => {
  const dateBounds = { from: 10, before: 40 };
  const prioritizedBounds = { from: 33, before: 40 };
  const standardKey = inboxWarmKey({ mode: 'standard', unread: false, sort: 'oldest', dateBounds });
  const priorityScope = {
    mode: 'prioritized',
    priorityWindow: 'first',
    bucket: 'attention',
    unread: false,
    sort: 'oldest',
    dateBounds: prioritizedBounds,
  } as const;
  const priorityKey = inboxWarmKey(priorityScope);
  await mount(ALL_SOURCES, true, { dateBounds, prioritizedBounds, standardSort: 'oldest', prioritizedSort: 'oldest' });
  await advance(WARM_FIRST_DELAY_MS);
  expect(warmPages.get(standardKey)).toBeDefined();
  expect(warmPages.get(priorityKey)).toBeDefined();
  await act(async () => localChanged?.({ kind: 'priorities', sequence: 1, accountIds: [] }));
  expect(warmPages.get(standardKey)).toBeDefined();
  expect(warmPages.get(priorityKey)).toBeUndefined();
  expect(warmPages.getCounts(inboxWarmCountKey(priorityScope))).toBeUndefined();
  await advance(WARM_DEBOUNCE_MS);
  expect(warmPages.get(priorityKey)).toBeDefined();
});
