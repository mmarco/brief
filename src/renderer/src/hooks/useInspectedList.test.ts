// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import type { InspectionItem, InspectionPage, InspectionSummary } from '../../../shared/web/sourceInspection';
import { SUMMARY_FALLBACK_MS, SUMMARY_HINT_DELAY_MS, SUMMARY_IMPORTING_MS, useInspectedList } from './useInspectedList';
import { READ_STATE_CHANGED } from '../lib/useInboxFilterCounts';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  vi.useRealTimers();
});

const summary = (
  source: InspectionSummary['source'],
  accountId: string,
  count: number,
  phase = 'complete',
  enabled = true,
): InspectionSummary => ({
  source,
  accountId,
  count,
  phase,
  enabled,
  label: accountId,
  lastSuccess: null,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
});
const row = (id: string, source: InspectionItem['source'], accountId: string): InspectionItem => ({
  id,
  source,
  accountId,
  title: id,
  preview: '',
  timestamp: 1,
  context: 'personal',
});
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve,
  };
}
function Harness({
  source,
  account,
  history = 'h1',
  mode = 'content',
  unread = false,
}: {
  source: string;
  account: string | null;
  history?: string;
  mode?: 'content' | 'inbox';
  unread?: boolean;
}): React.ReactElement {
  const list = useInspectedList(source, account, history, '', true, mode, unread);
  return React.createElement(
    'div',
    null,
    React.createElement('output', { 'data-testid': 'scope' }, `${list.source}:${list.account ?? ''}`),
    React.createElement('output', { 'data-testid': 'count' }, String(list.summary?.count ?? 'none')),
    React.createElement('output', { 'data-testid': 'total' }, String(list.total)),
    React.createElement(
      'output',
      { 'data-testid': 'unread-count' },
      String(list.unreadCounts.get(list.account ?? '') ?? 'none'),
    ),
    React.createElement('output', { 'data-testid': 'coverage-ready' }, String(list.summariesReady)),
    React.createElement('output', { 'data-testid': 'rows' }, list.rows.map((value) => value.id).join(',')),
    React.createElement('output', { 'data-testid': 'page' }, String(list.pages.index + 1)),
    React.createElement('output', { 'data-testid': 'stale' }, String(list.summariesStale)),
    React.createElement('output', { 'data-testid': 'error' }, list.error),
    React.createElement('output', { 'data-testid': 'rows-stale' }, String(list.rowsStale)),
    React.createElement('output', { 'data-testid': 'focus' }, String(list.restoreFocusId)),
    React.createElement('button', { 'data-testid': 'next', onClick: list.pages.next }, 'Next'),
    React.createElement('button', { 'data-testid': 'previous', onClick: list.pages.previous }, 'Previous'),
    React.createElement('button', { 'data-testid': 'refresh', onClick: list.reload }, 'Refresh'),
    React.createElement(
      'button',
      { 'data-testid': 'open', onClick: () => list.remember(list.rows[3]?.id ?? '') },
      'Open',
    ),
  );
}
async function mount(
  source: string,
  account: string | null,
  history = 'h1',
  mode: 'content' | 'inbox' = 'content',
  unread = false,
): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(React.createElement(Harness, { source, account, history, mode, unread })));
}
/** Inbox reads eligible and unread counts together (inbox-unread-filter): the eligible reads are the ones these tests count. */
type CountFilter = { unread?: boolean } | undefined;
const eligibleReads = (counts: { mock: { calls: unknown[][] } }): number =>
  counts.mock.calls.filter(([filter]) => !(filter as CountFilter)?.unread).length;
/** Eligible counts that fail `failures` times first; unread counts answer zero. */
function failingCounts(failures: number, value: Array<{ source: string; accountId: string; count: number }>) {
  return vi.fn(async (filter?: CountFilter) => {
    if (filter?.unread) return value.map((row) => ({ ...row, count: 0 }));
    if (failures-- > 0) throw new Error('counts unavailable');
    return value;
  });
}
async function change(source: string, account: string | null): Promise<void> {
  await act(async () => root!.render(React.createElement(Harness, { source, account })));
}
const output = (name: string): string => host.querySelector(`[data-testid="${name}"]`)?.textContent ?? '';

const click = async (name: string): Promise<void> => {
  await act(async () => host.querySelector<HTMLButtonElement>(`[data-testid="${name}"]`)!.click());
};
const settle = (): Promise<void> =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
/** `total` rows for one account, newest first, paged by the index of the next row. */
function pagedList(accountId: string, total: () => number, prefix = () => 'r') {
  return vi.fn(async (request: { accountId?: string; cursor?: string; limit: number }): Promise<InspectionPage> => {
    const start = request.cursor ? Number(request.cursor) : 0;
    const end = Math.min(total(), start + request.limit);
    return {
      rows: Array.from({ length: Math.max(0, end - start) }, (_v, i) =>
        row(`${prefix()}-${start + i}`, 'gmail', accountId),
      ),
      nextCursor: end < total() ? String(end) : null,
    };
  });
}

test('asks for 50 rows a page and resets to page 1 on account and source changes, dropping the old page', async () => {
  const late = deferred<InspectionPage>();
  const requests: Array<{ source: string; accountId?: string; cursor?: string; limit: number }> = [];
  setBriefForTests({
    inspectionSummaries: async () => [
      summary('apple-mail', 'A', 101),
      summary('apple-mail', 'B', 1),
      summary('gmail', 'G', 1),
    ],
    listSourceSyncStatus: async () => [],
    listInspectedContent: (request: {
      source: string;
      accountId?: string;
      cursor?: string;
      limit: number;
    }): Promise<InspectionPage> => {
      requests.push(request);
      if (request.accountId === 'A' && request.cursor) return late.promise;
      if (!request.accountId) return Promise.resolve({ rows: [], nextCursor: null });
      return Promise.resolve({
        rows: [row(`${request.accountId}-first`, request.source as InspectionItem['source'], request.accountId)],
        nextCursor: request.accountId === 'A' ? 'after-A' : null,
      });
    },
  });
  await mount('apple-mail', 'A');
  expect(output('rows')).toBe('A-first');
  expect(requests.at(-1)?.limit).toBe(50);
  await click('next');
  expect(requests.at(-1)?.cursor).toBe('after-A');
  await change('apple-mail', 'B');
  expect(output('scope')).toBe('apple-mail:B');
  await settle();
  expect(output('rows')).toBe('B-first');
  expect(requests.at(-1)).toMatchObject({ source: 'apple-mail', accountId: 'B' });
  expect(requests.at(-1)?.cursor).toBeUndefined();
  await act(async () => late.resolve({ rows: [row('A-late', 'apple-mail', 'A')], nextCursor: null }));
  expect([output('rows'), output('page')]).toEqual(['B-first', '1']);
  await change('gmail', 'G');
  await settle();
  expect(output('rows')).toBe('G-first');
  expect(requests.at(-1)).toMatchObject({ source: 'gmail', accountId: 'G' });
  expect(requests.at(-1)?.cursor).toBeUndefined();
});

test('Next and Previous replace the rows, never add to them', async () => {
  const list = pagedList('G', () => 120);
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'G', 120)],
    listSourceSyncStatus: async () => [],
    listInspectedContent: list,
  });
  await mount('gmail', 'G');
  expect(output('rows').split(',')).toHaveLength(50);
  await click('next');
  await settle();
  await click('next');
  await settle();
  expect([output('page'), output('rows').split(',').length, output('rows').split(',')[0]]).toEqual(['3', 20, 'r-100']);
  await click('previous');
  await settle();
  expect([output('page'), output('rows').split(',')[0], output('rows').split(',').length]).toEqual(['2', 'r-50', 50]);
});

test('retained rows remain readable while pending deletion clears them, and a failed coverage read is marked stale until the next succeeds', async () => {
  vi.useFakeTimers();
  let phase = 'complete';
  let failSummaries = false;
  const list = vi.fn(async (): Promise<InspectionPage> => ({
    rows: [row('retained', 'imessage', 'R')],
    nextCursor: null,
  }));
  setBriefForTests({
    inspectionSummaries: async () => {
      if (failSummaries) throw new Error('coverage offline');
      return [summary('imessage', 'R', phase === 'cleanup-pending' ? 0 : 1, phase, false)];
    },
    listSourceSyncStatus: async () => [],
    listInspectedContent: list,
  });
  await mount('imessage', 'R');
  expect(output('rows')).toBe('retained');
  expect(output('count')).toBe('1');
  failSummaries = true;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SUMMARY_FALLBACK_MS);
  });
  expect(output('stale')).toBe('true');
  expect(output('count')).toBe('1');
  phase = 'cleanup-pending';
  failSummaries = false;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SUMMARY_FALLBACK_MS);
  });
  expect(output('stale')).toBe('false');
  expect(output('count')).toBe('0');
  expect(output('rows')).toBe('');
  const before = list.mock.calls.length;
  await click('next');
  expect(list).toHaveBeenCalledTimes(before);
});

test('page 1 refreshes quietly after a source change; a later page stays and says so until Refresh', async () => {
  let change: ((event: { accountId: string; sequence: number }) => void) | undefined;
  let prefix = 'old';
  const list = pagedList(
    'large',
    () => 120,
    () => prefix,
  );
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'large', 120)],
    listSourceSyncStatus: async () => [],
    listInspectedContent: list,
    onSourceDataChanged: (callback: typeof change) => {
      change = callback;
      return () => {
        change = undefined;
      };
    },
  });
  await mount('gmail', 'large');
  prefix = 'new';
  await act(async () => change?.({ accountId: 'large', sequence: 1 }));
  await settle();
  expect([output('rows').split(',')[0], output('rows-stale')]).toEqual(['new-0', 'false']);
  await click('next');
  await settle();
  expect(output('rows').split(',')[0]).toBe('new-50');
  prefix = 'newer';
  const before = list.mock.calls.length;
  await act(async () => change?.({ accountId: 'large', sequence: 2 }));
  await settle();
  expect([output('rows-stale'), output('page'), output('rows').split(',')[0]]).toEqual(['true', '2', 'new-50']);
  expect(list).toHaveBeenCalledTimes(before);
  await click('refresh');
  await settle();
  expect([output('rows-stale'), output('page'), output('rows').split(',')[0]]).toEqual(['false', '2', 'newer-50']);
  expect(list.mock.calls.at(-1)?.[0].cursor).toBe('50');
});

test('summary reads do not overlap a slow IPC request', async () => {
  vi.useFakeTimers();
  const first = deferred<InspectionSummary[]>();
  const summaries = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue([summary('gmail', 'G', 0)]);
  setBriefForTests({
    inspectionSummaries: summaries,
    listSourceSyncStatus: async () => [],
    listInspectedContent: async () => ({ rows: [], nextCursor: null }),
  });
  await mount('gmail', null);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(6000);
  });
  expect(summaries).toHaveBeenCalledTimes(1);
  await act(async () => first.resolve([summary('gmail', 'G', 0)]));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SUMMARY_FALLBACK_MS);
  });
  expect(summaries).toHaveBeenCalledTimes(2);
});

test('Inbox counts refresh on source commits, not on every coverage poll', async () => {
  vi.useFakeTimers();
  let change: ((event: { accountId: string; sequence: number }) => void) | undefined;
  const counts = failingCounts(0, [
    { source: 'gmail', accountId: 'G', count: 1 },
    { source: 'apple-mail', accountId: 'A', count: 0 },
  ]);
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'G', 9), summary('apple-mail', 'A', 5)],
    inboxAccountCounts: counts,
    listSourceSyncStatus: async () => [],
    listInboxSource: async () => ({ rows: [row('received', 'gmail', 'G')], nextCursor: null }),
    onSourceDataChanged: (callback: typeof change) => {
      change = callback;
      return () => {
        change = undefined;
      };
    },
  });
  await mount('gmail', 'G', 'inbox-counts', 'inbox');
  expect(output('count')).toBe('1');
  expect(eligibleReads(counts)).toBe(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(eligibleReads(counts)).toBe(1);
  await act(async () => change?.({ accountId: 'A', sequence: 1 }));
  await settle();
  expect(eligibleReads(counts)).toBe(2);
  // Each eligible read comes with an unread one.
  expect(counts).toHaveBeenCalledTimes(4);
});

// Value: protects=Inbox recovers from a transient first count failure without showing a false zero or polling after success; fails_when=the failed count is never retried or counts follow coverage polling; why_new=the source-commit test starts with a successful count; seam=none
test('a first Inbox count failure retries and recovers without manual Refresh', async () => {
  vi.useFakeTimers();
  const counts = failingCounts(1, [{ source: 'gmail', accountId: 'G', count: 2 }]);
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'G', 9)],
    inboxAccountCounts: counts,
    listSourceSyncStatus: async () => [],
    listInboxSource: async () => ({ rows: [row('one', 'gmail', 'G'), row('two', 'gmail', 'G')], nextCursor: null }),
  });
  await mount('gmail', 'G', 'failed-counts', 'inbox');
  expect(output('coverage-ready')).toBe('false');
  expect(output('rows')).toBe('');
  expect(output('stale')).toBe('true');
  expect(output('error')).toContain('counts unavailable');
  expect(eligibleReads(counts)).toBe(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(eligibleReads(counts)).toBe(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(output('coverage-ready')).toBe('true');
  expect(output('count')).toBe('2');
  expect(output('rows')).toBe('one,two');
  expect(output('stale')).toBe('false');
  expect(output('error')).toBe('');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(eligibleReads(counts)).toBe(2);
});

// Value: protects=Inbox recovers after a longer count outage without repeated fast reads; fails_when=retries stop at 14 seconds or continue after recovery; why_new=the transient-failure test succeeds on the first retry; seam=none
test('keeps a slow retry after initial count failures and stops after recovery', async () => {
  vi.useFakeTimers();
  const counts = failingCounts(4, [{ source: 'gmail', accountId: 'G', count: 1 }]);
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'G', 9)],
    inboxAccountCounts: counts,
    listSourceSyncStatus: async () => [],
    listInboxSource: async () => ({ rows: [row('received', 'gmail', 'G')], nextCursor: null }),
  });
  await mount('gmail', 'G', 'slow-counts', 'inbox');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(14_000);
  });
  expect(eligibleReads(counts)).toBe(4);
  expect(output('coverage-ready')).toBe('false');
  expect(output('error')).toContain('counts unavailable');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(29_999);
  });
  expect(eligibleReads(counts)).toBe(4);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(eligibleReads(counts)).toBe(5);
  expect(output('coverage-ready')).toBe('true');
  expect(output('rows')).toBe('received');
  expect(output('error')).toBe('');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(eligibleReads(counts)).toBe(5);
});

// Value: protects=Inbox's Unread filter asks the reader for unread rows only and pages them against the unread count; fails_when=the hook drops `unread` from the request or totals the filtered list with the eligible count; why_new=the filter is new; seam=brief()
test('the Unread filter lists unread Inbox items as a list of its own, totalled by the unread count', async () => {
  const requests: Array<{ unread?: boolean; cursor?: string }> = [];
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'G', 9)],
    inboxAccountCounts: async (filter?: CountFilter) => [
      { source: 'gmail', accountId: 'G', count: filter?.unread ? 3 : 7 },
    ],
    listSourceSyncStatus: async () => [],
    listInboxSource: async (request: { unread?: boolean; cursor?: string }): Promise<InspectionPage> => {
      requests.push(request);
      return { rows: [row(request.unread ? 'unread-1' : 'any-1', 'gmail', 'G')], nextCursor: null };
    },
  });
  await mount('gmail', 'G', 'unread-filter', 'inbox', true);
  await settle();
  expect([output('rows'), output('total'), output('count'), output('unread-count')]).toEqual([
    'unread-1',
    '3',
    '7',
    '3',
  ]);
  expect(requests.at(-1)).toMatchObject({ unread: true });
  await act(async () =>
    root!.render(
      React.createElement(Harness, {
        source: 'gmail',
        account: 'G',
        history: 'unread-filter',
        mode: 'inbox',
        unread: false,
      }),
    ),
  );
  await settle();
  expect([output('rows'), output('total'), output('page')]).toEqual(['any-1', '7', '1']);
  expect(requests.at(-1)).not.toHaveProperty('unread');
});

test('Back to the same history entry returns to the same page and the opened row; a new entry starts on page 1', async () => {
  const list = pagedList('G', () => 160);
  setBriefForTests({
    inspectionSummaries: async () => [summary('gmail', 'G', 160)],
    listSourceSyncStatus: async () => [],
    listInspectedContent: list,
  });
  await mount('gmail', 'G', 'entry-1');
  await click('next');
  await settle();
  await click('next');
  await settle();
  await click('open');
  await act(async () => root!.unmount());
  host.remove();
  await mount('gmail', 'G', 'entry-1');
  await settle();
  expect([output('page'), output('rows').split(',')[0], output('focus')]).toEqual(['3', 'r-100', 'r-103']);
  expect(list.mock.calls.at(-1)?.[0].cursor).toBe('100');
  await act(async () => root!.unmount());
  host.remove();
  await mount('gmail', 'G', 'entry-2');
  await settle();
  expect([output('page'), output('rows').split(',')[0], output('focus')]).toEqual(['1', 'r-0', 'null']);
});

// Coverage refreshes on change, not by polling (refactoring-roadmap-2026-10 D6, content-inspection delta).
type Change = { accountId: string; sequence: number };
function eventBrief(summaries: () => InspectionSummary[]) {
  const data = new Set<(change: Change) => void>();
  const status = new Set<() => void>();
  // Every subscriber hears each event, as the preload's do.
  const listeners = {
    data: (change: Change) => data.forEach((callback) => callback(change)),
    status: () => status.forEach((callback) => callback()),
  };
  const reads = vi.fn(async () => summaries());
  setBriefForTests({
    inspectionSummaries: reads,
    inboxAccountCounts: async (filter?: { unread?: boolean }) =>
      summaries().map((s) => ({ source: s.source, accountId: s.accountId, count: filter?.unread ? 0 : s.count })),
    listSourceSyncStatus: async () => [],
    listInboxSource: async () => ({ rows: [row('m', 'gmail', 'G')], nextCursor: null }),
    listInspectedContent: async () => ({ rows: [row('m', 'gmail', 'G')], nextCursor: null }),
    onSourceDataChanged: (callback: (change: Change) => void) => {
      data.add(callback);
      return () => data.delete(callback);
    },
    onConnectorStatusChanged: (callback: () => void) => {
      status.add(callback);
      return () => status.delete(callback);
    },
  });
  return { reads, listeners };
}
const advance = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

test('while nothing changes, Inbox reads coverage at most four times in two minutes', async () => {
  vi.useFakeTimers();
  const { reads } = eventBrief(() => [summary('gmail', 'G', 3)]);
  await mount('gmail', 'G', 'idle', 'inbox');
  expect(reads).toHaveBeenCalledTimes(1);
  await advance(120_000 - 1);
  // The mount read, then the fallback at 30, 60 and 90 s.
  expect(reads).toHaveBeenCalledTimes(4);
  expect(output('count')).toBe('3');
});

test('a source commit, a read choice or a connector change re-reads coverage within a second', async () => {
  vi.useFakeTimers();
  let count = 3;
  const { reads, listeners } = eventBrief(() => [summary('gmail', 'G', count)]);
  await mount('gmail', 'G', 'events', 'content');
  expect(reads).toHaveBeenCalledTimes(1);

  count = 4;
  await act(async () => listeners.data({ accountId: 'G', sequence: 1 }));
  expect(SUMMARY_HINT_DELAY_MS).toBeLessThan(1000);
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(output('count')).toBe('4');

  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(3);

  await act(async () => listeners.status());
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(4);

  // A Contact decision renames rows but moves no coverage.
  await act(async () => listeners.data({ accountId: 'contacts', sequence: 2 }));
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(4);
});

test('a burst of commits shares one coverage read', async () => {
  vi.useFakeTimers();
  const { reads, listeners } = eventBrief(() => [summary('gmail', 'G', 3)]);
  await mount('gmail', 'G', 'burst', 'content');
  for (let i = 1; i <= 5; i++) {
    await act(async () => listeners.data({ accountId: 'G', sequence: i }));
    await advance(SUMMARY_HINT_DELAY_MS / 5 - 1);
  }
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(2);
});

// Value: protects=coverage still moves during a long import that commits more often than the quiet period; fails_when=later hints restart the quiet timer (a debounce), so coverage freezes until the import pauses; why_new=the short-burst test passes either way; seam=none
test('a long run of commits still re-reads coverage about twice a second, not after it ends', async () => {
  vi.useFakeTimers();
  const { reads, listeners } = eventBrief(() => [summary('gmail', 'G', 3)]);
  await mount('gmail', 'G', 'long-burst', 'content');
  // A commit every 100 ms for 1.2 s.
  for (let i = 0; i < 12; i++) {
    await act(async () => listeners.data({ accountId: 'G', sequence: i + 1 }));
    await advance(100);
  }
  // The mount read, then one at 500 ms and one at 1,000 ms: never one per commit, never none until the end.
  expect(reads).toHaveBeenCalledTimes(3);
});

// Value: protects=an unmounted or reloaded list stops listening and reading; fails_when=cleanup forgets an unsubscribe, a listener or a timer, so hidden views keep reading coverage on every event; why_new=no test fires events after unmount or reload; seam=none
test('Refresh and unmount end the old subscriptions and timers: no duplicate or hidden coverage reads', async () => {
  vi.useFakeTimers();
  const { reads, listeners } = eventBrief(() => [summary('gmail', 'G', 3)]);
  await mount('gmail', 'G', 'cleanup', 'content');
  expect(reads).toHaveBeenCalledTimes(1);
  await click('refresh');
  await settle();
  expect(reads).toHaveBeenCalledTimes(2);
  // One subscription after Refresh: a hint reads once, not once per effect run.
  await act(async () => listeners.data({ accountId: 'G', sequence: 1 }));
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(3);
  // A hint pending at unmount, then every kind of hint and the fallback period after it.
  await act(async () => listeners.status());
  await act(async () => root!.unmount());
  await act(async () => {
    listeners.data({ accountId: 'G', sequence: 2 });
    listeners.status();
    window.dispatchEvent(new Event(READ_STATE_CHANGED));
  });
  await advance(SUMMARY_FALLBACK_MS * 3);
  expect(reads).toHaveBeenCalledTimes(3);
});

test('a hint during a coverage read reads once more after it', async () => {
  vi.useFakeTimers();
  const slow = deferred<InspectionSummary[]>();
  let count = 3;
  const { reads, listeners } = eventBrief(() => [summary('gmail', 'G', count)]);
  await mount('gmail', 'G', 'during', 'content');
  reads.mockReturnValueOnce(slow.promise);
  await act(async () => listeners.data({ accountId: 'G', sequence: 1 }));
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(2);
  count = 5;
  await act(async () => listeners.data({ accountId: 'G', sequence: 2 }));
  await advance(SUMMARY_HINT_DELAY_MS);
  expect(reads).toHaveBeenCalledTimes(2);
  await act(async () => slow.resolve([summary('gmail', 'G', 4)]));
  await advance(0);
  expect(reads).toHaveBeenCalledTimes(3);
  expect(output('count')).toBe('5');
});

test('the fallback brings coverage current within thirty seconds when a commit sends no event', async () => {
  vi.useFakeTimers();
  let count = 3;
  const { reads } = eventBrief(() => [summary('gmail', 'G', count)]);
  await mount('gmail', 'G', 'missed', 'content');
  count = 9;
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(output('count')).toBe('3');
  await advance(1);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(output('count')).toBe('9');
});

test('a first coverage read that fails retries soon, before the first success', async () => {
  vi.useFakeTimers();
  let fail = true;
  const { reads } = eventBrief(() => {
    if (fail) throw new Error('reader-unavailable');
    return [summary('gmail', 'G', 2)];
  });
  await mount('gmail', 'G', 'first-failure', 'content');
  expect(output('coverage-ready')).toBe('false');
  fail = false;
  await advance(2000);
  expect(reads).toHaveBeenCalledTimes(2);
  expect(output('count')).toBe('2');
});

// Value: protects=a coverage outage before coverage first loads retries at 2, 4 and 8 s then every 30 s; after it loaded, the held coverage stays stale until the next event or fallback read (the spec's retry rule); fails_when=the ladder runs after a success, or the first load never retries soon; why_new=only the first 2 s retry was tested; seam=none
test('a failed coverage read retries at 2, 4 and 8 s before coverage loads, and on the next event or fallback after', async () => {
  vi.useFakeTimers();
  let fail = true;
  const { reads, listeners } = eventBrief(() => {
    if (fail) throw new Error('reader-unavailable');
    return [summary('gmail', 'G', 2)];
  });
  await mount('gmail', 'G', 'outage', 'content');
  await advance(2000);
  expect(reads).toHaveBeenCalledTimes(2);
  await advance(4000);
  expect(reads).toHaveBeenCalledTimes(3);
  await advance(8000);
  expect(reads).toHaveBeenCalledTimes(4);
  fail = false;
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(4);
  await advance(1);
  expect([reads.mock.calls.length, output('count'), output('stale')]).toEqual([5, '2', 'false']);
  // Loaded: a failure keeps the held coverage, marked stale, and waits for the fallback.
  fail = true;
  await advance(SUMMARY_FALLBACK_MS);
  expect([reads.mock.calls.length, output('count'), output('stale')]).toEqual([6, '2', 'true']);
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(6);
  // An event re-reads at once, and a success clears the stale mark.
  fail = false;
  await act(async () => listeners.data({ accountId: 'G', sequence: 1 }));
  await advance(SUMMARY_HINT_DELAY_MS);
  expect([reads.mock.calls.length, output('stale')]).toEqual([7, 'false']);
});

// Value: protects=coverage keeps moving during a first import, whose run announces only at its end; fails_when=the hook waits the 30 s fallback while an importing account's coverage moves; why_new=no test has an importing account; seam=none
test('while the coverage of an importing account moves, coverage re-reads every 5 s; once it stops, every 30 s', async () => {
  vi.useFakeTimers();
  let phase = 'importing';
  let count = 10;
  const { reads } = eventBrief(() => [summary('gmail', 'G', count, phase)]);
  await mount('gmail', 'G', 'importing', 'content');
  // The first read has nothing to compare with: the fallback brings the second.
  count = 60;
  await advance(SUMMARY_FALLBACK_MS);
  expect([reads.mock.calls.length, output('count')]).toEqual([2, '60']);
  count = 120;
  await advance(SUMMARY_IMPORTING_MS);
  expect([reads.mock.calls.length, output('count')]).toEqual([3, '120']);
  phase = 'complete';
  await advance(SUMMARY_IMPORTING_MS);
  expect(reads).toHaveBeenCalledTimes(4);
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(4);
  await advance(1);
  expect(reads).toHaveBeenCalledTimes(5);
});

// Value: protects=a connected account that only says it imports (lost session, unsaved picker) keeps the idle bound; fails_when=the 5 s poll keys on the phase alone; why_new=the spec's idle scenario must hold on a profile with such an account; seam=none
test('a connected account stuck in importing, with nothing moving, keeps the idle bound of four reads in two minutes', async () => {
  vi.useFakeTimers();
  const { reads } = eventBrief(() => [summary('slack', 'S', 5, 'importing')]);
  await mount('slack', 'S', 'stuck-enabled', 'content');
  await advance(120_000 - 1);
  expect(reads).toHaveBeenCalledTimes(4);
});

// Value: protects=the idle bound on a profile where one account sits in importing while another account's checks move its own coverage; fails_when=movement of any account, not of the importing one, earns the 5 s cadence; why_new=every other cadence test has one account; seam=none
test('another account moving its own coverage does not give a stuck importing account the 5 s cadence', async () => {
  vi.useFakeTimers();
  let checks = 0;
  const { reads } = eventBrief(() => [summary('slack', 'S', 5, 'importing'), summary('gmail', 'G', (checks += 1))]);
  await mount('gmail', 'G', 'two-accounts', 'content');
  await advance(120_000 - 1);
  expect(reads).toHaveBeenCalledTimes(4);
});

// Value: protects=the idle bound when an account held in importing (a Slack conversation refused, still retried) is checked every 30 s and each check moves only lastSuccess; fails_when=lastSuccess counts as import movement; why_new=the stuck test holds lastSuccess constant; seam=none
test('an importing account whose checks commit nothing but move lastSuccess keeps the idle bound', async () => {
  vi.useFakeTimers();
  const { reads } = eventBrief(() => [{ ...summary('slack', 'S', 5, 'importing'), lastSuccess: Date.now() }]);
  await mount('slack', 'S', 'checks-only', 'content');
  await advance(120_000 - 1);
  expect(reads).toHaveBeenCalledTimes(4);
});

// Value: protects=the idle bound when an account flips into 'importing' and back with nothing committed (an Apple Calendar re-walk every 5 minutes, a Slack pause ending); fails_when=an account newly reporting importing counts as movement; why_new=other cadence tests keep one phase; seam=none
test('an account that only flips into importing and back, with nothing committed, keeps the idle bound', async () => {
  vi.useFakeTimers();
  let reads0 = 0;
  const { reads } = eventBrief(() => [
    summary('apple-calendar', 'C', 40, (reads0 += 1) % 2 === 0 ? 'importing' : 'complete'),
  ]);
  await mount('apple-calendar', 'C', 'rewalk', 'content');
  await advance(120_000 - 1);
  expect(reads).toHaveBeenCalledTimes(4);
});

// Value: protects=an import that moved and then stalls while still importing returns to the 30 s fallback after three still reads; fails_when=the still-read count never runs out, so a stalled import reads every 5 s forever; why_new=other cadence tests never move, always move, or end by changing phase; seam=none
// Value: protects=after coverage loaded, a failing read waits for the fallback even while an import was moving, so a broken reader is not retried every 5 s; fails_when=the import cadence outranks the failure rule; why_new=the retry test has no importing account; seam=none
test('a failed read during a moving import waits for the 30 s fallback, not the 5 s cadence', async () => {
  vi.useFakeTimers();
  let count = 1;
  let fail = false;
  const { reads } = eventBrief(() => {
    if (fail) throw new Error('reader-unavailable');
    return [summary('gmail', 'G', count, 'importing')];
  });
  await mount('gmail', 'G', 'failing-import', 'content');
  count = 2;
  await advance(SUMMARY_FALLBACK_MS);
  expect(reads).toHaveBeenCalledTimes(2);
  fail = true;
  await advance(SUMMARY_IMPORTING_MS);
  expect([reads.mock.calls.length, output('stale')]).toEqual([3, 'true']);
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(3);
  await advance(1);
  expect(reads).toHaveBeenCalledTimes(4);
});

test('an import that stalls returns to the 30 s fallback after three still reads', async () => {
  vi.useFakeTimers();
  let count = 1;
  const { reads } = eventBrief(() => [summary('gmail', 'G', count, 'importing')]);
  await mount('gmail', 'G', 'stalled-import', 'content');
  count = 2;
  await advance(SUMMARY_FALLBACK_MS);
  expect(reads).toHaveBeenCalledTimes(2);
  // Three still reads 5 s apart, then the fallback.
  await advance(3 * SUMMARY_IMPORTING_MS);
  expect(reads).toHaveBeenCalledTimes(5);
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(5);
  await advance(1);
  expect(reads).toHaveBeenCalledTimes(6);
});

// Value: protects=coverage keeps the 5 s cadence through an import that commits in lumps more than 5 s apart; fails_when=one unchanged read drops a live import to the 30 s fallback; why_new=the import test moves on every read; seam=none
test('an import that commits every 10 s keeps the 5 s cadence between its commits', async () => {
  vi.useFakeTimers();
  const start = Date.now();
  const { reads } = eventBrief(() => [summary('gmail', 'G', Math.floor((Date.now() - start) / 10_000), 'importing')]);
  await mount('gmail', 'G', 'lumpy-import', 'content');
  // The first read has nothing to compare with; the fallback read sees the import move.
  await advance(SUMMARY_FALLBACK_MS);
  expect(reads).toHaveBeenCalledTimes(2);
  await advance(30_000);
  // Every 5 s from there, through still reads between the 10 s commits.
  expect(reads).toHaveBeenCalledTimes(8);
});

// Value: protects=an account left 'importing' after Cancel or a keep Disconnect does not keep coverage on the 5 s poll forever, even while its coverage still moves; fails_when=the poll keys on the phase and movement without the account being connected; why_new=the importing test has an enabled account only, and a still coverage passes without the enabled check; seam=none
test('a disconnected account still marked importing does not keep the 5 s poll, even while its coverage moves', async () => {
  vi.useFakeTimers();
  // Its coverage moves on every read (a deletion or late bodies), yet it is not connected.
  let count = 10;
  const { reads } = eventBrief(() => [summary('gmail', 'G', (count += 1), 'importing', false)]);
  await mount('gmail', 'G', 'stuck-importing', 'content');
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(1);
  await advance(1);
  expect(reads).toHaveBeenCalledTimes(2);
  // The second read moved, but a disconnected account waits for the fallback, not SUMMARY_IMPORTING_MS.
  await advance(SUMMARY_FALLBACK_MS - 1);
  expect(reads).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(reads).toHaveBeenCalledTimes(3);
});
