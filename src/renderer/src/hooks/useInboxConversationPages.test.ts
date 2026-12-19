// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { useInboxConversationPages } from './useInboxConversationPages';
import {
  INBOX_PAGE_SIZE,
  type InboxConversationPage,
  type InboxConversationRow,
  type InboxConversationScope,
} from '../../../shared/web/inboxConversations';
import type { InspectionItem } from '../../../shared/web/sourceInspection';
import { brief, setBriefForTests } from '../lib/brief.js';
import { inboxWarmCountKey, inboxWarmKey, warmPages } from '../lib/warmPages';
import { READ_STATE_CHANGED } from '../lib/useInboxFilterCounts';
import type { SourceDataChange } from '../../../shared/web/sourceDataChange';
import type { SourceEvidencePurge } from '../../../shared/web/sourceLifecycle';
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let history = 0;
let host: HTMLDivElement,
  root: Root,
  state: ReturnType<typeof useInboxConversationPages>,
  change: (update?: SourceDataChange) => void,
  purge: (change: SourceEvidencePurge) => void;
const read = vi.fn();
const page = (generation = 'one', cursor: string | null = 'next'): InboxConversationPage => ({
  rows: [],
  nextCursor: cursor,
  conversationCount: 75,
  messageCount: 140,
  generation,
});
function Probe({
  source = 'gmail',
  pageEnabled = true,
}: {
  source?: InboxConversationScope['source'];
  pageEnabled?: boolean;
}) {
  state = useInboxConversationPages({ source }, true, 'history-' + history, 'visit', pageEnabled);
  return null;
}
const mount = async (source: InboxConversationScope['source'] = 'gmail', pageEnabled = true) =>
  act(async () =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(Probe, { source, pageEnabled }))),
  );
beforeEach(() => {
  warmPages.clear();
  history++;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  read.mockReset();
  read.mockResolvedValue(page());
  setBriefForTests({
    listInboxConversations: read,
    onSourceDataChanged: (cb: (update: SourceDataChange) => void) => {
      // The bridge always names the change; a plain committed one when a test names none.
      change = (update = { accountId: 'A', sequence: 0 }) => cb(update);
      return () => {};
    },
    onSourceEvidencePurged: (cb: (change: SourceEvidencePurge) => void) => {
      purge = cb;
      return () => {};
    },
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});
const prepared = (): InboxConversationPage => ({ ...page('prepared', null), conversationCount: 12, messageCount: 30 });
// Value: protects=a collapsed heading is complete on the first paint (spec: Open Inbox from the sidebar);
// fails_when=the heading waits for its own count read; why_new=warm-prioritized-inbox-open 3.1
it('a collapsed section shows its prepared count before its read answers', async () => {
  read.mockImplementation(() => new Promise(() => {}));
  warmPages.setCounts(inboxWarmCountKey({ source: 'gmail' }), prepared());
  await mount('gmail', false);
  expect([state.total, state.messageTotal, state.countsReady]).toEqual([12, 30, true]);
  expect(state.groups).toEqual([]);
});
// Value: protects=a limit-1 count never appears as a section's rows (spec: Open a collapsed section); fails_when=the
// prepared count seeds the page; why_new=warm-prioritized-inbox-open 3.1
it('an expanded section keeps the count and never draws it as a row', async () => {
  read.mockImplementation(() => new Promise(() => {}));
  warmPages.setCounts(inboxWarmCountKey({ source: 'gmail' }), prepared());
  await mount('gmail', false);
  await mount('gmail', true);
  expect(state.total).toBe(12);
  expect(state.groups).toEqual([]);
  expect(state.loading).toBe(true);
});
// Value: protects=a prepared count is only a first paint (spec: quiet refresh); fails_when=the prepared count outlives
// the section's own read; why_new=warm-prioritized-inbox-open 3.1
it('its own count read replaces the prepared count', async () => {
  warmPages.setCounts(inboxWarmCountKey({ source: 'gmail' }), prepared());
  await mount('gmail', false);
  expect([state.total, state.messageTotal]).toEqual([75, 140]);
});
function OldestProbe() {
  state = useInboxConversationPages({ source: 'gmail', sort: 'oldest' }, true, 'history-' + history, 'visit');
  return null;
}
// Value: protects=a saved order never opens on the Newest first view (spec: A view that was not prepared);
// fails_when=the order is missing from a key; why_new=warm-prioritized-inbox-open 3.1
it('a list in Oldest first order uses no prepared page or count', async () => {
  read.mockImplementation(() => new Promise(() => {}));
  warmPages.set(inboxWarmKey({ source: 'gmail' }), { items: [], nextCursor: null, meta: prepared() }, []);
  warmPages.setCounts(inboxWarmCountKey({ source: 'gmail' }), prepared());
  await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(OldestProbe))));
  expect(state.total).toBeNull();
  expect(state.countsReady).toBe(false);
});
it('refreshes a Prioritized count at its stored mute expiry without a source event', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  read.mockResolvedValue({ ...page('before'), nextChangeAt: 1100 });
  await mount('gmail', false);
  expect(read).toHaveBeenCalledTimes(1);
  read.mockResolvedValue({ ...page('after'), nextChangeAt: null });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
  expect(read).toHaveBeenCalledTimes(2);
});
it('uses the initial page for conversation and message counts without a second grouped query', async () => {
  await mount();
  expect(state.total).toBe(75);
  expect(state.messageTotal).toBe(140);
  expect(read.mock.calls).toEqual([[{ source: 'gmail', limit: 25 }]]);
});
it('a collapsed bucket reads counts without loading its page', async () => {
  await mount('gmail', false);
  expect(read.mock.calls).toEqual([[{ source: 'gmail', countsOnly: true, limit: 1 }]]);
  expect(state.total).toBe(75);
  expect(state.groups).toEqual([]);
});
it('reloads an enabled page once and takes its new counts, while a collapsed bucket reloads counts only', async () => {
  await mount();
  read.mockClear();
  read.mockResolvedValue({ ...page('two'), conversationCount: 76, messageCount: 141 });
  await act(async () => state.reload());
  expect(read.mock.calls).toEqual([[{ source: 'gmail', limit: 25 }]]);
  expect(state.total).toBe(76);
  expect(state.messageTotal).toBe(141);
  await mount('gmail', false);
  read.mockClear();
  await act(async () => state.reload());
  expect(read.mock.calls).toEqual([[{ source: 'gmail', countsOnly: true, limit: 1 }]]);
});
it('retains later pages for equal-total generation changes and restarts from the top', async () => {
  await mount();
  await act(async () => state.pages.next());
  expect(state.pages.index).toBe(1);
  read.mockResolvedValue(page('changed'));
  await act(async () => change());
  expect(state.rowsStale).toBe(true);
  await act(async () => state.pages.next());
  expect(read.mock.calls.at(-1)?.[0]).toEqual({ source: 'gmail', limit: 25 });
  expect(state.pages.index).toBe(0);
});
it('a changed cursor preserves counts and Retry replaces the cursor with a fresh first page', async () => {
  await mount();
  read.mockImplementation(async (q) => {
    if (q.cursor) throw Error('inbox-conversations-changed');
    return page();
  });
  await act(async () => state.pages.next());
  expect(state.rowsStale).toBe(true);
  expect(state.total).toBe(75);
  await act(async () => state.pages.retry());
  expect(state.pages.index).toBe(0);
  expect(state.error).toBe('');
});
it('fences old-scope count failures while rapid source changes read independently', async () => {
  let reject: (e: Error) => void = () => {};
  read.mockImplementation((q) =>
    q.source === 'gmail' && q.limit === 1 ? new Promise((_r, j) => (reject = j)) : Promise.resolve(page()),
  );
  await mount('gmail', false);
  await mount('slack');
  await act(async () => reject(Error('old source failure')));
  expect(state.countsError).toBe('');
  expect(state.total).toBe(75);
});
it('clears a collapsed count error when its enabled page succeeds', async () => {
  read.mockRejectedValueOnce(Error('counts unavailable'));
  await mount('gmail', false);
  expect(state.countsError).toContain('counts unavailable');
  await mount('gmail', true);
  expect(state.countsError).toBe('');
  expect(state.total).toBe(75);
  expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1, 25]);
});
it('retries an in-flight page after a newer count accepts a different generation', async () => {
  let resolveOld: (value: InboxConversationPage) => void = () => {};
  read.mockImplementation((q) =>
    q.limit === 1
      ? Promise.resolve(page('new'))
      : read.mock.calls.filter(([request]) => request.limit === 25).length === 1
        ? new Promise((resolve) => {
            resolveOld = resolve;
          })
        : Promise.resolve(page('new')),
  );
  await mount();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(state.total).toBe(75);
  await act(async () => resolveOld(page('old')));
  expect(read.mock.calls.map(([request]) => request.limit)).toEqual([25, 1, 25]);
  expect(state.pages.meta?.generation).toBe('new');
  expect(state.rowsStale).toBe(false);
});
it('keeps a newer count failure when an older in-flight page succeeds', async () => {
  let resolveOld: (value: InboxConversationPage) => void = () => {};
  read.mockImplementation((q) =>
    q.limit === 1
      ? Promise.reject(Error('counts unavailable'))
      : new Promise((resolve) => {
          resolveOld = resolve;
        }),
  );
  await mount();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(state.countsError).toContain('counts unavailable');
  await act(async () => resolveOld(page()));
  expect(state.pages.meta?.generation).toBe('one');
  expect(state.countsError).toContain('counts unavailable');
});

it('mail and Slack do not regroup on idle timers, but refresh on focus and committed changes', async () => {
  vi.useFakeTimers();
  try {
    await mount();
    read.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(read).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new Event('focus')));
    expect(read).toHaveBeenCalledTimes(1);
    await mount('slack');
    read.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(60000));
    expect(read).not.toHaveBeenCalled();
    await act(async () => change());
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
it('drops prepared counts and refreshes a held Gmail page after sleeping past midnight', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(2026, 10, 1, 23, 59, 58));
    const oldKey = inboxWarmCountKey({ source: 'gmail' });
    await mount('gmail');
    read.mockClear();
    read.mockResolvedValue(page('next-day'));
    vi.setSystemTime(new Date(2026, 10, 2, 8, 0, 0));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(inboxWarmCountKey({ source: 'gmail' })).not.toBe(oldKey);
    expect(read.mock.calls.some(([q]) => q.limit === 25 && !q.cursor)).toBe(true);
    expect(state.pages.meta?.generation).toBe('next-day');
  } finally {
    vi.useRealTimers();
  }
});
it('chat unread windows continue refreshing as messages age', async () => {
  vi.useFakeTimers();
  try {
    await mount('imessage');
    read.mockClear();
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

// Value: protects=the window refreshes on a new generation without the retry-on-fence path (refactoring-roadmap-2026-10 D4); fails_when=a changed generation stops refreshing the page, or a page read under constant change triggers further reads; seam=the hook over brief()
it('refreshes the page once when a change event brings a new generation, and not for the same one', async () => {
  await mount('slack');
  read.mockClear();
  await act(async () => change());
  expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1]);
  read.mockClear();
  read.mockResolvedValue(page('two'));
  await act(async () => change());
  expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1, 25]);
  expect(state.pages.meta?.generation).toBe('two');
  expect(state.error).toBe('');
  expect(state.rowsStale).toBe(false);
});
it('does not loop when every read returns a newer generation than the last', async () => {
  vi.useFakeTimers();
  try {
    let n = 0;
    read.mockImplementation(async () => page(`g${++n}`, null));
    await mount('slack');
    read.mockClear();
    await act(async () => change());
    await act(async () => vi.advanceTimersByTimeAsync(120000));
    // The event's count saw a new generation and refreshed the page once; the page's own newer generation asks for nothing more.
    expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1, 25]);
    expect(state.error).toBe('');
    expect(state.countsError).toBe('');
    expect(state.total).toBe(75);
  } finally {
    vi.useRealTimers();
  }
});
it('takes a result without a generation as it is', async () => {
  read.mockResolvedValue({ rows: [], nextCursor: null, conversationCount: 3, messageCount: 4 });
  await mount();
  expect(state.total).toBe(3);
  expect(state.error).toBe('');
});

function ScopeProbe({ scope }: { scope: InboxConversationScope }): null {
  useInboxConversationPages(scope, true, 'history-' + history, 'visit');
  return null;
}
it.each<InboxConversationScope>([
  { mode: 'standard', unread: false },
  { mode: 'prioritized', bucket: 'attention', unread: true },
  { mode: 'prioritized', bucket: 'muted', unread: false },
])('asks for 25 conversations per page in %o', async (scope) => {
  await act(async () => root.render(React.createElement(ScopeProbe, { scope })));
  expect(INBOX_PAGE_SIZE).toBe(25);
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ limit: 25 }));
});

function row(key: string): InboxConversationRow {
  return {
    key,
    targetId: key + '-t',
    targetUnread: true,
    unreadCount: 1,
    messageCount: 1,
    conversation: { source: 'gmail', accountId: 'A', identity: { kind: 'native', id: key } },
    representative: { id: key + '-t' } as InspectionItem,
    stars: [],
    starred: false,
    priorityGroup: null,
  };
}
function WarmProbe({ scope }: { scope: InboxConversationScope }): null {
  state = useInboxConversationPages(scope, true, 'history-' + history, 'visit');
  return null;
}
const mountScope = (scope: InboxConversationScope) =>
  act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(WarmProbe, { scope }))));
const warmAll = (): void => {
  warmPages.prepare([inboxWarmKey({ mode: 'standard', unread: false })]);
  warmPages.set(
    inboxWarmKey({ mode: 'standard', unread: false }),
    {
      items: [row('g1')],
      nextCursor: null,
      meta: { ...page(), rows: [row('g1')], conversationCount: 1, messageCount: 1 },
    },
    ['A'],
  );
};
it('opens on the warm page for its exact scope while page 1 reads', async () => {
  warmAll();
  read.mockReturnValue(new Promise(() => undefined));
  await mountScope({ mode: 'standard', unread: false });
  expect(state.rows.map((r) => r.id)).toEqual(['g1']);
  expect(state.ready).toBe(true);
});
it('never opens on a warm page of another scope', async () => {
  warmAll();
  read.mockReturnValue(new Promise(() => undefined));
  await mountScope({ mode: 'standard', unread: false, source: 'gmail', accountId: 'A' });
  expect(state.rows).toEqual([]);
  expect(state.loading).toBe(true);
});
it('never opens on the All sources warm page under Email only or Messaging only', async () => {
  warmAll();
  read.mockReturnValue(new Promise(() => undefined));
  await mountScope({ mode: 'standard', unread: false, group: 'email' });
  expect(state.rows).toEqual([]);
  expect(state.loading).toBe(true);
  await mountScope({ mode: 'standard', unread: false, group: 'messaging' });
  expect(state.rows).toEqual([]);
});
it('opens on the warm page of its own source choice', async () => {
  const scope: InboxConversationScope = { mode: 'standard', unread: true, group: 'messaging' };
  warmPages.prepare([inboxWarmKey(scope)]);
  warmPages.set(
    inboxWarmKey(scope),
    {
      items: [row('m1')],
      nextCursor: null,
      meta: { ...page(), rows: [row('m1')], conversationCount: 1, messageCount: 1 },
    },
    ['A'],
  );
  read.mockReturnValue(new Promise(() => undefined));
  await mountScope(scope);
  expect(state.rows.map((r) => r.id)).toEqual(['m1']);
});
it('holds its key while mounted and writes its own page 1 back', async () => {
  const scope: InboxConversationScope = { mode: 'standard', unread: false };
  const key = inboxWarmKey(scope);
  warmPages.prepare([key]);
  read.mockResolvedValue({ ...page(), rows: [row('g2')], nextCursor: null });
  await mountScope(scope);
  await act(async () => undefined);
  expect(warmPages.get<InboxConversationRow, InboxConversationPage>(key)?.items[0]?.key).toBe('g2');
  expect(warmPages.isHeld(key)).toBe(true);
  act(() => root.unmount());
  expect(warmPages.isHeld(key)).toBe(false);
  root = createRoot(host);
});
function SwitchProbe({ on }: { on: boolean }): null {
  state = useInboxConversationPages({ mode: 'standard', unread: true }, on, 'history-' + history, 'visit');
  return null;
}
// Value: protects=a list turned on later opens on the newest prepared page (spec: Select Standard after the open);
// fails_when=the page stored when the visit began is drawn; why_new=warm-prioritized-inbox-open review finding 1
it('a list turned on after the visit began opens on the newest prepared page', async () => {
  const key = inboxWarmKey({ mode: 'standard', unread: true });
  const stored = (id: string) =>
    warmPages.set(key, { items: [row(id)], nextCursor: null, meta: { ...page(), rows: [row(id)] } }, ['A']);
  warmPages.prepare([key]);
  stored('old');
  read.mockReturnValue(new Promise(() => undefined));
  const render = (on: boolean) =>
    act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(SwitchProbe, { on }))));
  await render(false);
  stored('fresh');
  await render(true);
  expect(state.rows.map((r) => r.id)).toEqual(['fresh']);
});
// Value: protects=a section that is never prepared always reports its loading state (spec: Open a collapsed section);
// fails_when=its own page is written back and reopens old; why_new=warm-prioritized-inbox-open review finding 2
it('a section that is not prepared keeps no page for its next open', async () => {
  const scope: InboxConversationScope = { mode: 'prioritized', unread: false, sort: 'newest', bucket: 'muted' };
  warmPages.prepare([inboxWarmKey({ mode: 'prioritized', unread: false, bucket: 'attention' })]);
  read.mockResolvedValue({ ...page(), rows: [row('old-muted')], nextCursor: null });
  await mountScope(scope);
  expect(warmPages.get(inboxWarmKey(scope))).toBeUndefined();
  act(() => root.unmount());
  root = createRoot(host);
  read.mockReturnValue(new Promise(() => undefined));
  await mountScope(scope);
  expect(state.rows).toEqual([]);
  expect(state.loading).toBe(true);
});
it('a Brief star (an Inbox change) or a Chat favorite re-reads the rows, so their stars follow', async () => {
  let inbox: (change: { sequence: number; kind: string; accountIds: string[] }) => void = () => {},
    chat: (change: { sequence: number; kind: string; accountIds: string[] }) => void = () => {};
  setBriefForTests({
    listInboxConversations: read,
    onSourceDataChanged: () => () => {},
    onInboxLocalChanged: (cb: typeof inbox) => ((inbox = cb), () => {}),
    onChatLocalChanged: (cb: typeof chat) => ((chat = cb), () => {}),
  });
  await mount('whatsapp');
  read.mockClear();
  // The saved source choice moves no row.
  await act(async () => inbox({ sequence: 1, kind: 'inbox-navigation', accountIds: [] }));
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValue(page('starred'));
  await act(async () => inbox({ sequence: 2, kind: 'stars', accountIds: ['W'] }));
  expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1, 25]);
  read.mockClear();
  read.mockResolvedValue(page('favorite'));
  await act(async () => chat({ sequence: 1, kind: 'favorites', accountIds: ['W'] }));
  expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1, 25]);
  // A priorities write or a matching batch (add-inbox-priorities D9) re-sorts the rows in place, as a Done does.
  read.mockClear();
  read.mockResolvedValue(page('matched'));
  await act(async () => inbox({ sequence: 3, kind: 'priorities', accountIds: [] }));
  expect(read.mock.calls.map(([q]) => q.limit)).toEqual([1, 25]);
});

// Unread page 1 keeps a chosen group until an explicit list read (fix-unread-held-row-and-approval-card D1).
const unreadScope: InboxConversationScope = { mode: 'standard', unread: true };
const listed = (rows: InboxConversationRow[], generation: string, count: number, cursor: string | null = null) => ({
  rows,
  nextCursor: cursor,
  generation,
  conversationCount: count,
  messageCount: count,
});
it('publishes a waiting page before its summary and drops an old generation completion', async () => {
  const scope: InboxConversationScope = {
    mode: 'prioritized',
    bucket: 'attention',
    priorityWindow: { groupId: 'p1' },
  };
  let finish: (value: Array<{ id: string; summary: string; version: string }>) => void = () => {};
  const summarize = vi.fn(
    () =>
      new Promise<Array<{ id: string; summary: string; version: string }>>((resolve) => {
        finish = resolve;
      }),
  );
  setBriefForTests({ ...brief(), listInboxConversations: read, summarizeInboxPriorityRows: summarize });
  const waiting = (key: string) => ({
    ...row(key),
    priorityGroup: { id: 'p1', text: 'Plan', today: false } as const,
  });
  read.mockResolvedValue(listed([waiting('first')], 'one', 1));
  await mountScope(scope);
  expect(state.rows.map((value) => value.id)).toEqual(['first']);
  expect(state.summaries.size).toBe(0);
  expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ priorityWindow: { groupId: 'p1' } }), 'one', 'p1');
  read.mockResolvedValue(listed([waiting('second')], 'two', 1));
  await act(async () => state.pages.refresh());
  await act(async () => finish([{ id: 'first-t', summary: 'Old result', version: 'v1' }]));
  expect(state.summaries.size).toBe(0);
});
it('keeps a validated line through a quiet refresh and drops it after invalidation', async () => {
  const scope: InboxConversationScope = {
    mode: 'prioritized',
    bucket: 'attention',
    priorityWindow: { groupId: 'p1' },
  };
  const waiting = { ...row('first'), priorityGroup: { id: 'p1', text: 'Plan', today: false } as const };
  const value = { id: 'first-t', summary: 'Move the meeting.', version: 'v1' };
  const originalRead = vi.fn(async () => 'Can we move the meeting?');
  const summarize = vi
    .fn()
    .mockResolvedValueOnce([value])
    .mockImplementation(() => new Promise(() => {}));
  setBriefForTests({
    ...brief(),
    listInboxConversations: read,
    summarizeInboxPriorityRows: summarize,
    getInboxPriorityRowOriginal: originalRead,
  });
  read.mockResolvedValue(listed([waiting], 'one', 1));
  await mountScope(scope);
  expect(state.summaries.get(value.id)?.summary).toBe(value.summary);
  expect(originalRead).not.toHaveBeenCalled();
  expect(await state.summaries.get(value.id)?.loadOriginal()).toBe('Can we move the meeting?');
  expect(originalRead).toHaveBeenCalledWith(expect.anything(), 'one', 'p1', value.id, value.version);
  await act(async () => state.pages.refresh());
  expect(state.summaries.get(value.id)?.summary).toBe(value.summary);
  read.mockResolvedValue(listed([waiting], 'two', 1));
  await act(async () => state.pages.refresh());
  expect(state.summaries.size).toBe(0);
  act(() => root.unmount());
  root = createRoot(host);
  await mountScope(scope);
  expect(state.summaries.size).toBe(0);
});
it('discards cached wording from a page captured before its representative was purged', async () => {
  const deleted = { ...row('deleted'), summaryVersion: 'v1', priorityGroup: { id: 'always' } as const };
  const oldPage = {
    ...listed([deleted], 'before', 1),
    cachedSummaries: [{ id: deleted.targetId, version: 'v1', summary: 'Deleted wording' }],
  };
  let resolve!: (page: InboxConversationPage) => void;
  read
    .mockImplementationOnce(
      () =>
        new Promise<InboxConversationPage>((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValue(listed([], 'after', 0));
  await mountScope({ mode: 'prioritized', bucket: 'attention' });
  await act(async () => purge({ recordIds: [deleted.targetId], accountIds: [] }));
  await act(async () => resolve(oldPage));
  expect(state.summaries.has(deleted.targetId)).toBe(false);
  expect(state.groups).toHaveLength(0);
});
it('shows a persisted summary on the first accepted page before a missing row receives a reply', async () => {
  const make = (key: string) => ({ ...row(key), summaryVersion: 'v1', priorityGroup: { id: 'always' } as const });
  const cached = { id: 'first-t', version: 'v1', summary: 'Review schedule.', compact: 'Review.' };
  const original = vi.fn(async () => 'Original message');
  const summarize = vi.fn(() => new Promise<never>(() => {}));
  setBriefForTests({
    ...brief(),
    listInboxConversations: read,
    summarizeInboxPriorityRows: summarize,
    getInboxPriorityRowOriginal: original,
  });
  read.mockResolvedValue({ ...listed([make('first'), make('second')], 'gen', 2), cachedSummaries: [cached] });
  await mountScope({ mode: 'prioritized', bucket: 'attention' });
  expect(state.summaries.get(cached.id)).toMatchObject(cached);
  expect(summarize).toHaveBeenCalledWith(expect.anything(), 'gen', 'always', [cached.id]);
  await state.summaries.get(cached.id)?.loadOriginal();
  expect(original).toHaveBeenCalledWith(expect.anything(), 'gen', 'always', cached.id, 'v1');
});

it('shows the first batch while the next waits, retains an unchanged version on sync, and uses the new original fence', async () => {
  const scope: InboxConversationScope = { mode: 'prioritized', bucket: 'attention' };
  const make = (key: string, version = 'v1') => ({
    ...row(key),
    summaryVersion: version,
    priorityGroup: { id: 'always' } as const,
  });
  const first = { id: 'first-t', version: 'v1', summary: 'First summary.' };
  const second = { id: 'second-t', version: 'v1', summary: 'Second summary.' };
  let finish!: (rows: (typeof first)[]) => void;
  const summarize = vi
    .fn()
    .mockResolvedValueOnce([first])
    .mockImplementation(
      () =>
        new Promise<(typeof first)[]>((resolve) => {
          finish = resolve;
        }),
    );
  const original = vi.fn(async () => 'Original');
  setBriefForTests({
    ...brief(),
    listInboxConversations: read,
    summarizeInboxPriorityRows: summarize,
    getInboxPriorityRowOriginal: original,
  });
  read.mockResolvedValue(listed([make('first'), make('second')], 'one', 2));
  await mountScope(scope);
  expect(state.summaries.get(first.id)?.summary).toBe(first.summary);
  expect(summarize).toHaveBeenLastCalledWith(expect.anything(), 'one', 'always', [first.id]);
  const finishPreviousPage = finish;
  read.mockResolvedValue(listed([make('first'), make('second')], 'two', 2));
  await act(async () => state.pages.refresh());
  expect(state.summaries.get(first.id)?.summary).toBe(first.summary);
  await state.summaries.get(first.id)?.loadOriginal();
  expect(original).toHaveBeenLastCalledWith(expect.anything(), 'two', 'always', first.id, 'v1');
  await act(async () => finishPreviousPage([second]));
  expect(state.summaries.get(second.id)?.summary).toBe(second.summary);
  read.mockResolvedValue(listed([make('second', 'v2')], 'three', 1));
  await act(async () => state.pages.refresh());
  expect(state.summaries.size).toBe(0);
});
it('continues to the next batch when an older page delivered the first one during the request', async () => {
  const items = ['first', 'second'].map((key) => ({
    ...row(key),
    summaryVersion: 'v1',
    priorityGroup: { id: 'always' } as const,
  }));
  const first = { id: 'first-t', summary: 'Review', version: 'v1' };
  const second = { id: 'second-t', summary: 'Reply', version: 'v1' };
  let finishOld!: (rows: (typeof first)[]) => void;
  let finishNew!: (rows: (typeof first)[]) => void;
  const summarize = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishNew = resolve;
        }),
    )
    .mockResolvedValueOnce([second]);
  setBriefForTests({ ...brief(), listInboxConversations: read, summarizeInboxPriorityRows: summarize });
  read.mockResolvedValue(listed(items, 'one', 2));
  await mountScope({ mode: 'prioritized', bucket: 'attention' });
  read.mockResolvedValue(listed(items, 'two', 2));
  await act(async () => state.pages.refresh());
  await act(async () => finishOld([first]));
  await act(async () => finishNew([first]));
  expect([...state.summaries.keys()]).toEqual([first.id, second.id]);
});
it('clears an open summary and reloads its page when the selected text model changes', async () => {
  const scope: InboxConversationScope = {
    mode: 'prioritized',
    bucket: 'attention',
    priorityWindow: { groupId: 'p1' },
  };
  const waiting = { ...row('first'), priorityGroup: { id: 'p1', text: 'Plan', today: false } as const };
  let announce: (change: { sequence: number; kind: 'priority-summary-route'; accountIds: string[] }) => void = () => {};
  const summarize = vi
    .fn()
    .mockResolvedValueOnce([{ id: 'first-t', summary: 'Old model line', version: 'v1' }])
    .mockImplementation(() => new Promise(() => {}));
  setBriefForTests({
    ...brief(),
    listInboxConversations: read,
    summarizeInboxPriorityRows: summarize,
    onInboxLocalChanged: (callback: typeof announce) => {
      announce = callback;
      return () => {};
    },
  });
  read.mockResolvedValue(listed([waiting], 'one', 1));
  await mountScope(scope);
  expect(state.summaries.get('first-t')?.summary).toBe('Old model line');
  await act(async () => announce({ sequence: 1, kind: 'priority-summary-route', accountIds: [] }));
  expect(state.summaries.size).toBe(0);
  expect(read.mock.calls.filter(([request]) => request.limit === INBOX_PAGE_SIZE)).toHaveLength(2);
  expect(summarize).toHaveBeenCalledTimes(2);
});
it.each<InboxConversationScope>([
  { mode: 'standard' },
  { mode: 'prioritized', bucket: 'caught-up' },
  { mode: 'prioritized', bucket: 'muted' },
])('does not request summaries outside waiting rows in %o', async (scope) => {
  const summarize = vi.fn(async () => []);
  setBriefForTests({ ...brief(), listInboxConversations: read, summarizeInboxPriorityRows: summarize });
  read.mockResolvedValue(
    listed([{ ...row('one'), priorityGroup: { id: 'p1', text: 'Plan', today: false } }], 'one', 1),
  );
  await mountScope(scope);
  expect(summarize).not.toHaveBeenCalled();
  expect(state.summaries.size).toBe(0);
});
const keys = (): string[] => state.groups.map((group) => group.key);
const readChanged = async (): Promise<void> => {
  await act(async () => change());
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
};
it('under Unread a chosen group stays on page 1 through change-driven re-reads until Refresh', async () => {
  warmPages.prepare([inboxWarmKey(unreadScope)]);
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountScope(unreadScope);
  expect(keys()).toEqual(['g1', 'g2']);
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('g2')], 'two', 1));
  await readChanged();
  expect(read.mock.calls.filter(([q]) => q.limit === 25)).toHaveLength(2);
  expect(keys()).toEqual(['g1', 'g2']);
  expect(state.rows[0]).toMatchObject({ id: 'g1', unread: false });
  expect(state.groups[0]).toMatchObject({ unreadCount: 0, targetUnread: false });
  expect(state.rows[1]).toMatchObject({ id: 'g2', unread: true });
  expect(state.total).toBe(1);
  // The warm page stays the server's page.
  expect(
    warmPages.get<InboxConversationRow, InboxConversationPage>(inboxWarmKey(unreadScope))?.items.map((r) => r.key),
  ).toEqual(['g2']);
  await act(async () => state.pages.refresh());
  expect(keys()).toEqual(['g2']);
});
it('a held group the server still returns keeps its unread weight', async () => {
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountScope(unreadScope);
  act(() => state.hold('g1'));
  read.mockResolvedValue(
    listed([row('g2'), { ...row('g1'), unreadCount: 1, targetUnread: false, stars: ['brief'] }], 'two', 2),
  );
  await readChanged();
  expect(keys()).toEqual(['g2', 'g1']);
  expect(state.rows[1]).toMatchObject({ id: 'g1', unread: true });
  expect(state.groups[1]?.unreadCount).toBe(1);
  // Once its last unread member is read it stays at its first shown place with the server's latest row, read.
  read.mockResolvedValue(listed([row('g2')], 'three', 1));
  await readChanged();
  expect(keys()).toEqual(['g1', 'g2']);
  expect(state.groups[0]).toMatchObject({ unreadCount: 0, stars: ['brief'] });
});
it('holds clear on page turn and on a source key change', async () => {
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 3, 'next'));
  await mountScope(unreadScope);
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('g2')], 'two', 2, 'next'));
  await readChanged();
  expect(keys()).toEqual(['g1', 'g2']);
  read.mockImplementation(async (q) =>
    q.cursor ? listed([row('g3')], 'two', 2) : listed([row('g2')], 'two', 2, 'next'),
  );
  await act(async () => state.pages.next());
  expect(keys()).toEqual(['g3']);
  await act(async () => state.pages.previous());
  expect(keys()).toEqual(['g2']);

  read.mockResolvedValue(listed([row('g1'), row('g2')], 'three', 2));
  await act(async () => state.pages.refresh());
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('s1')], 'slack', 1));
  await mountScope({ ...unreadScope, source: 'slack' });
  expect(keys()).toEqual(['s1']);
  read.mockResolvedValue(listed([row('g2')], 'four', 1));
  await mountScope(unreadScope);
  await act(async () => undefined);
  expect(keys()).toEqual(['g2']);
});
it('hold is a no-op outside Unread', async () => {
  const all: InboxConversationScope = { mode: 'standard', unread: false };
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountScope(all);
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('g2')], 'two', 1));
  await readChanged();
  expect(keys()).toEqual(['g2']);
});

it('an account removal releases its holds, and another account keeps them', async () => {
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountScope(unreadScope);
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('g2')], 'two', 1));
  await act(async () => change({ accountId: 'B', sequence: 1, removal: true }));
  expect(keys()).toEqual(['g1', 'g2']);
  read.mockResolvedValue(listed([row('g2')], 'three', 1));
  await act(async () => change({ accountId: 'A', sequence: 2, removal: true }));
  expect(keys()).toEqual(['g2']);
});
it('a Delete from Brief of a held group releases it', async () => {
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountScope(unreadScope);
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('g2')], 'two', 1));
  await readChanged();
  expect(keys()).toEqual(['g1', 'g2']);
  await act(async () => purge({ recordIds: ['g1-t'], accountIds: [] }));
  expect(keys()).toEqual(['g2']);
});
function ToggleProbe({
  scope,
  enabled,
  pageEnabled,
}: {
  scope: InboxConversationScope;
  enabled: boolean;
  pageEnabled: boolean;
}): null {
  state = useInboxConversationPages(scope, enabled, 'history-' + history, 'visit', pageEnabled);
  return null;
}
const mountToggle = (scope: InboxConversationScope, enabled: boolean, pageEnabled = true) =>
  act(async () =>
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(ToggleProbe, { scope, enabled, pageEnabled })),
    ),
  );
it('a mode round-trip (the list disabled, then enabled) releases its holds', async () => {
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountToggle(unreadScope, true);
  act(() => state.hold('g1'));
  await mountToggle(unreadScope, false);
  read.mockResolvedValue(listed([row('g2')], 'two', 1));
  await mountToggle(unreadScope, true);
  await act(async () => undefined);
  expect(keys()).toEqual(['g2']);
});
it('the Muted bucket holds its own, and collapsing it then Refresh releases them', async () => {
  const muted: InboxConversationScope = { mode: 'prioritized', bucket: 'muted', unread: true };
  read.mockResolvedValue(listed([row('m1'), row('m2')], 'one', 2));
  await mountToggle(muted, true);
  act(() => state.hold('m1'));
  read.mockResolvedValue(listed([row('m2')], 'two', 1));
  await readChanged();
  expect(keys()).toEqual(['m1', 'm2']);
  await mountToggle(muted, true, false);
  await act(async () => state.reload());
  read.mockResolvedValue(listed([row('m2')], 'three', 1));
  await mountToggle(muted, true, true);
  await act(async () => undefined);
  expect(keys()).toEqual(['m2']);
});
it('holds stop at 25, so page 1 never shows more than 50 rows', async () => {
  const many = Array.from({ length: 30 }, (_, i) => row('r' + i));
  read.mockResolvedValue(listed(many, 'one', 30));
  await mountScope(unreadScope);
  act(() => {
    for (const group of many) state.hold(group.key);
  });
  const fresh = Array.from({ length: 25 }, (_, i) => row('n' + i));
  read.mockResolvedValue(listed(fresh, 'two', 25));
  await readChanged();
  expect(keys().filter((key) => key.startsWith('r'))).toEqual(many.slice(0, 25).map((group) => group.key));
  expect(keys()).toHaveLength(50);
});

it('release() drops every hold, so the next change-driven read leaves the row out (Mark all read)', async () => {
  read.mockResolvedValue(listed([row('g1'), row('g2')], 'one', 2));
  await mountScope(unreadScope);
  act(() => state.hold('g1'));
  read.mockResolvedValue(listed([row('g2')], 'two', 1));
  await readChanged();
  expect(keys()).toEqual(['g1', 'g2']);
  act(() => state.release());
  read.mockResolvedValue(listed([], 'three', 0));
  await readChanged();
  expect(keys()).toEqual([]);
});
// Value: protects=review B-I2: the section names the generation it accepted last, so the done counts and lists follow
// every change that moves it; fails_when=the hook hides the generation or names one it did not accept; why_new=final
// review
it('names the generation of the newest page or count it accepted', async () => {
  read.mockResolvedValue(page('one'));
  await mount('gmail', false);
  expect(state.generation).toBe('one');
  read.mockResolvedValue(page('two'));
  await act(async () => change());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(state.generation).toBe('two');
});
