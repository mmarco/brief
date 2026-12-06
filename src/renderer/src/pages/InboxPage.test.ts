// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { InspectionSummary } from '../../../shared/web/sourceInspection';
import type {
  InboxConversationPage,
  InboxConversationRef,
  InboxConversationRequest,
  InboxConversationRow,
  InboxPriorityGroup,
  InboxTargetRequest,
  StarOrigin,
} from '../../../shared/web/inboxConversations';
import { brief, setBriefForTests } from '../lib/brief.js';
import { inboxWarmKey, warmPages } from '../lib/warmPages';
import { focusRow } from '../lib/usePageFocus';
import {
  NavigationHistoryProvider,
  useNavigationNavigate,
  useOptionalNavigationHistory,
  useNavigationVisitStore,
} from '../lib/navigationHistoryContext.js';
import { InboxChoiceProvider } from '../lib/inboxChoice';
import { InboxNav } from '../components/sidebar/InboxNav';
import { READ_STATE_CHANGED, inboxFilterCounts } from '../lib/useInboxFilterCounts';
import { TOAST_EVENT, type ToastDetail } from '../lib/openInSource';
import type { ContactAttention, RecordAttention } from '../../../shared/web/attention';
/** Every toast the page shows (the app's ToastHost is not mounted here). */
const toasts: ToastDetail[] = [];
window.addEventListener(TOAST_EVENT, (event) => toasts.push((event as CustomEvent<ToastDetail>).detail));
const reader = vi.hoisted(() => ({
  requests: [] as InboxTargetRequest[],
  /** Each reader request's fallback scope (move-unread-starred-to-filters): undefined without one. */
  fallbacks: [] as unknown[],
  sessionKeys: [] as string[],
  display: true,
  unavailable: false,
  // The reader's Previous/Next: the page's onSelect as last rendered.
  select: null as ((id: string, context: boolean) => void) | null,
  headings: [] as Array<{
    request: InboxTargetRequest;
    emit: (heading: { recordId: string; title: string; source: string } | null) => void;
  }>,
}));
// InboxPage reads chat Mark read jobs from the chat state; these tests start none.
vi.mock('../lib/chatState', () => ({ useChatState: () => ({ jobs: [], revision: 0, summaries: [] }) }));
// Threads' cards have their own tests (ChatThreadFeed.test.ts); the page owns what a card's onOpen does.
const threadFeed = vi.hoisted(() => ({ props: null as any }));
vi.mock('../components/chat/ChatThreadFeed', () => ({
  ChatThreadFeed: (props: any) => ((threadFeed.props = props), null),
}));
// Page tests own URL/scope/focus policy. Native reader loading and visibility have adjacent reader tests.
vi.mock('../components/inbox/InboxConversationReader', async () => {
  const React = await import('react');
  return {
    InboxConversationReader: (props: any) => {
      const key = JSON.stringify(props.request),
        callback = React.useRef(props);
      callback.current = props;
      reader.select = props.onSelect;
      reader.sessionKeys.push(props.sessionKey);
      const [ready, setReady] = React.useState(false),
        [failed, setFailed] = React.useState(false);
      React.useEffect(() => {
        reader.requests.push(props.request);
        reader.fallbacks.push(props.fallbackScope);
        reader.headings.push({ request: props.request, emit: props.onHeading });
        let live = true;
        void brief()
          .resolveInboxConversationTarget(props.request)
          .then(
            (target) => {
              if (!live) return;
              callback.current.onTarget(target);
              if (target && !reader.unavailable) {
                const row = {
                  id: props.request.recordId,
                  source: target.conversation.source,
                  accountId: target.conversation.accountId,
                  title: 'Selected',
                  preview: 'Selected body',
                  timestamp: 1,
                  context: 'personal',
                  unread: true,
                };
                callback.current.onRecord(row);
                if (reader.display) callback.current.onDisplayed(row.id);
              }
              setReady(true);
            },
            () => live && setFailed(true),
          );
        return () => {
          live = false;
        };
      }, [key]);
      return React.createElement(
        'div',
        { 'data-testid': 'reader-detail' },
        failed
          ? React.createElement('button', null, 'Retry')
          : ready
            ? reader.unavailable
              ? 'Unavailable'
              : props.request.recordId
            : 'Loading',
      );
    },
  };
});
const { InboxPage } = await import('./InboxPage');
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const summary = (
  source: InspectionSummary['source'],
  accountId: string,
  count: number,
  phase = 'complete',
  enabled = true,
): InspectionSummary => ({
  source,
  accountId,
  label: accountId,
  count,
  phase,
  enabled,
  lastSuccess: null,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
});
const group = (
  id: string,
  source: 'gmail' | 'imessage' | 'slack' = 'gmail',
  accountId = 'G',
  targetId = id,
  unreadCount = 1,
  targetUnread = unreadCount > 0,
): InboxConversationRow => ({
  key: id,
  conversation: { source, accountId, identity: { kind: 'native', id } },
  representative: {
    id: `preview-${id}`,
    source,
    accountId,
    title: id,
    preview: `Preview ${id}`,
    timestamp: 2,
    context: 'personal',
    unread: false,
  },
  targetId,
  targetUnread,
  messageCount: 3,
  unreadCount,
  stars: [],
  starred: false,
  priorityGroup: null,
});
let rows: InboxConversationRow[],
  summaries: InspectionSummary[],
  gone: boolean,
  failCoverage: boolean,
  failCounts: boolean,
  /** The conversations the People filter's Contact takes part in (main's set, D5). */
  contactKeys: ReadonlySet<string>,
  /** The conversations with a reported attachment (main's set, D6). */
  attachmentKeys: ReadonlySet<string>,
  /** The conversations with a Favorite (main's set, compact-inbox-density-and-controls D5). */
  favoriteKeys: ReadonlySet<string>;
let list: ReturnType<typeof vi.fn>,
  favoritesPage: ReturnType<typeof vi.fn>,
  chatThreads: ReturnType<typeof vi.fn>,
  resolve: ReturnType<typeof vi.fn>,
  setRead: ReturnType<typeof vi.fn>,
  markChat: ReturnType<typeof vi.fn>;
function Controls() {
  const navigate = useNavigate(),
    [params] = useSearchParams(),
    { pathname } = useLocation();
  const toOther = useNavigationNavigate('drilldown');
  const history = useOptionalNavigationHistory();
  return React.createElement(
    'div',
    null,
    React.createElement('output', { 'data-testid': 'url' }, params.toString()),
    React.createElement('output', { 'data-testid': 'back-label' }, history?.back?.label ?? ''),
    React.createElement('button', { onClick: () => toOther('/contact/one') }, 'Other'),
    React.createElement('button', { onClick: () => history?.go(-1) }, 'Destination Back'),
    React.createElement('button', { onClick: () => history?.go(1) }, 'Destination Forward'),
    React.createElement('output', { 'data-testid': 'path' }, pathname),
    ...['Back', 'Forward', 'Inbox'].map((name) =>
      React.createElement(
        'button',
        {
          key: name,
          onClick: () =>
            name === 'Inbox'
              ? navigate('/inbox?source=gmail', { state: { listVisit: true } })
              : navigate(name === 'Back' ? -1 : 1),
        },
        name,
      ),
    ),
  );
}
let mounts = 0;
async function mount(route = '/inbox?source=gmail', stateOrNavigation: unknown = null) {
  const withNavigation = stateOrNavigation === true;
  const state = withNavigation ? null : stateOrNavigation;
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        {
          // A fresh router (and choice provider) for every mount, also a second one in one test.
          key: ++mounts,
          initialEntries: [
            {
              pathname: route.split('?')[0]!,
              search: route.includes('?') ? '?' + route.split('?')[1] : '',
              key: Math.random().toString(),
              state,
            },
          ],
        },
        React.createElement(
          InboxChoiceProvider,
          null,
          withNavigation
            ? React.createElement(NavigationHistoryProvider, null, React.createElement(InboxTestContents))
            : React.createElement(InboxTestContents),
        ),
      ),
    ),
  );
}
function InboxTestContents() {
  return React.createElement(
    React.Fragment,
    null,
    React.createElement(
      Routes,
      null,
      React.createElement(Route, { key: 'all', path: '/inbox', element: React.createElement(InboxPage) }),
      React.createElement(Route, { key: 'view', path: '/inbox/:view', element: React.createElement(InboxPage) }),
    ),
    React.createElement(Controls),
    React.createElement(InboxNav, { onNavigate: () => undefined }),
  );
}
test('labels the opened Inbox visit from the resolved reader record', async () => {
  await mount('/inbox?source=gmail', true);
  await click('[data-inbox-record="one"]');
  expect(text()).toContain('one');
  await act(async () => buttons('Other').click());
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('Selected');
});
test('restores the same reader session after Destination Back', async () => {
  await mount('/inbox?source=gmail', true);
  await click('[data-inbox-record="one"]');
  const openedSession = reader.sessionKeys.at(-1);
  expect(openedSession).toBeTruthy();
  await act(async () => buttons('Other').click());
  await act(async () => buttons('Destination Back').click());
  expect(host.querySelector('[data-testid="reader-detail"]')).not.toBeNull();
  expect(reader.sessionKeys.at(-1)).toBe(openedSession);
});
test('Close returns to the originating Inbox page and focuses its selected row', async () => {
  rows = Array.from({ length: 26 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?source=gmail', true);
  await click('[data-testid="page-next"]');
  expect(host.querySelector('[data-inbox-record="item-25"]')).not.toBeNull();
  await click('[data-inbox-record="item-25"]');
  expect(host.querySelector('[data-inbox-record="item-25"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('2');
  await click('[data-testid="inbox-close-reader"]');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1)));
  expect(host.querySelector('[data-inbox-record="item-25"]')).not.toBeNull();
  expect(document.activeElement).toBe(host.querySelector('[data-inbox-record="item-25"]'));
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('');
});
test('keeps a saved Email-only list visit when opening a row writes the choice into its URL', async () => {
  rows = Array.from({ length: 26 }, (_, index) => group(`item-${index}`));
  setBriefForTests({
    ...brief(),
    inboxNavigation: async () => ({
      choice: { kind: 'group', group: 'email' },
      filtersShown: true,
      filtersRowShown: true,
      sort: 'newest',
    }),
  });
  await mount('/inbox', true);
  await click('[data-testid="page-next"]');
  await click('[data-inbox-record="item-25"]');
  expect(url()).toContain('only=email');
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('2');
  await click('[data-testid="inbox-close-reader"]');
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('2');
  expect(host.querySelector('[data-inbox-record="item-25"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('');
});
test('keeps the originating Inbox page while opening a second reader from its list', async () => {
  rows = Array.from({ length: 27 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?source=gmail', true);
  await click('[data-testid="page-next"]');
  await click('[data-inbox-record="item-25"]');
  expect(host.querySelector('[data-inbox-record="item-26"]')).not.toBeNull();
  await click('[data-inbox-record="item-26"]');
  expect(host.querySelector('[data-inbox-record="item-26"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('2');
  await click('[data-testid="inbox-close-reader"]');
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
  expect(host.querySelector('[data-inbox-record="item-26"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('2');
  await act(async () => buttons('Destination Back').click());
  expect(reader.requests.at(-1)?.recordId).toBe('item-25');
  expect(host.querySelector('[data-inbox-record="item-26"]')).not.toBeNull();
});
test('keeps a later list page when Inbox starts with a reader already open', async () => {
  rows = Array.from({ length: 28 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?source=gmail&mode=standard&record=item-0', true);
  await click('[data-testid="page-next"]');
  await click('[data-inbox-record="item-25"]');
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('2');
  expect(host.querySelector('[data-inbox-record="item-25"]')?.getAttribute('aria-pressed')).toBe('true');
});
test('Close at a direct Inbox reader link dismisses to its current Inbox scope', async () => {
  await mount('/inbox?source=gmail&record=one', true);
  await click('[data-testid="inbox-close-reader"]');
  expect(host.querySelector('[data-testid="url"]')?.textContent).toBe('source=gmail&mode=standard');
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
});
test('restores the reader pane scroll position after leaving and returning', async () => {
  function InboxRoute() {
    return useLocation().pathname === '/inbox' ? React.createElement(InboxPage) : null;
  }
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox?source=gmail'] },
        React.createElement(
          InboxChoiceProvider,
          null,
          React.createElement(
            NavigationHistoryProvider,
            null,
            React.createElement(React.Fragment, null, React.createElement(InboxRoute), React.createElement(Controls)),
          ),
        ),
      ),
    ),
  );
  await click('[data-inbox-record="one"]');
  const pane = host.querySelector<HTMLElement>('.brief-inbox__reader-pane')!;
  pane.scrollTop = 44;
  await act(async () => pane.dispatchEvent(new Event('scroll')));
  // Capture the last position even if the browser has not emitted a scroll event yet.
  pane.scrollTop = 58;
  // A menu/focus transition can reset the pane before React unmounts it.
  // The activated control's pointer event has already captured the reading position.
  await act(async () =>
    pane
      .querySelector<HTMLElement>('[data-testid="reader-detail"]')!
      .dispatchEvent(new Event('pointerdown', { bubbles: true })),
  );
  pane.scrollTop = 0;
  await act(async () => pane.dispatchEvent(new Event('scroll')));
  await act(async () => buttons('Other').click());
  await act(async () => buttons('Destination Back').click());
  expect(host.querySelector<HTMLElement>('.brief-inbox__reader-pane')?.scrollTop).toBe(58);
});
test('retains a saved list anchor through a failed restore and Retry', async () => {
  const load = list.getMockImplementation()!;
  list.mockRejectedValue(new Error('temporary page failure'));
  let visits!: ReturnType<typeof useNavigationVisitStore>;
  let origin = '';
  const slot = 'anchor:inbox:all:source:gmail:*:standard';
  const anchor = { itemId: 'one', viewportOffset: 0, focusId: 'one' };
  function ReturningInbox() {
    visits = useNavigationVisitStore();
    origin = useOptionalNavigationHistory()!.visitId;
    const [show, setShow] = React.useState(false);
    React.useEffect(() => {
      visits.set(origin, slot, anchor);
      setShow(true);
    }, []);
    return show ? React.createElement(InboxPage) : null;
  }
  const scroll = vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  try {
    await act(async () =>
      root.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: ['/inbox?source=gmail&mode=standard'] },
          React.createElement(
            InboxChoiceProvider,
            null,
            React.createElement(NavigationHistoryProvider, { children: React.createElement(ReturningInbox) }),
          ),
        ),
      ),
    );
    expect(text()).toContain('Retry');
    expect(visits.get(origin, slot)).toEqual(anchor);
    list.mockImplementation(load);
    await act(async () => buttons('Retry').click());
    expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
    expect((document.activeElement as HTMLElement).closest('[data-row-id="one"]')).not.toBeNull();
  } finally {
    scroll.mockRestore();
  }
});
/** The saved Inbox choice (All sources) and the events the choice provider listens to. */
const navigationStubs = {
  inboxNavigation: async () => ({ choice: { kind: 'all' }, filtersShown: true, filtersRowShown: true, sort: 'newest' }),
  setInboxNavigation: async (n: unknown) => n,
  onInboxLocalChanged: () => () => {},
  onConnectorStatusChanged: () => () => {},
  onSourceDataChanged: () => () => {},
};
async function openSources() {
  if (!document.querySelector('[data-testid="inbox-check-card"]'))
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-sources"]')!.click());
  return [
    ...document.querySelectorAll<HTMLButtonElement>('.inbox-sources__scopes button, .inbox-sources__providers button'),
  ];
}
async function chooseSource(label: string) {
  const option = (await openSources()).find(
    (item) => item.querySelector('.inbox-sources__label')?.firstChild?.textContent === label,
  )!;
  await act(async () => option.click());
}
const listHead = () => host.querySelector('.brief-inbox__list-scope')?.textContent;
const path = () => host.querySelector('[data-testid="path"]')?.textContent;
const url = () => host.querySelector('[data-testid="url"]')?.textContent;
const click = async (selector: string) => {
  if (selector.includes('inbox-refresh')) await openSources();
  await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
};
const text = () => host.textContent ?? '';
const buttons = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === name)!;
beforeEach(() => {
  warmPages.clear();
  toasts.length = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  rows = [group('one')];
  summaries = [summary('gmail', 'G', 3)];
  gone = false;
  failCoverage = false;
  failCounts = false;
  contactKeys = new Set();
  attachmentKeys = new Set();
  favoriteKeys = new Set();
  favoritesPage = vi.fn(async () => ({ items: [], total: 4, nextCursor: null, incompleteSources: [] }));
  reader.requests = [];
  reader.fallbacks = [];
  reader.sessionKeys = [];
  reader.display = true;
  reader.unavailable = false;
  reader.select = null;
  reader.headings = [];
  list = vi.fn(async (request: InboxConversationRequest): Promise<InboxConversationPage> => {
    if (failCounts && request.limit === 1) throw Error('counts offline');
    const filtered = rows.filter(
      (g) =>
        (!request.source || g.conversation.source === request.source) &&
        (!request.accountId || g.conversation.accountId === request.accountId) &&
        (!request.unread || g.unreadCount > 0) &&
        (!request.contactId || contactKeys.has(g.key)) &&
        (!request.favorites || favoriteKeys.has(g.key)) &&
        (!request.attachments || attachmentKeys.has(g.key)),
    );
    // Oldest first lists the same groups the other way round (main's order, harmonize-inbox-view-controls D4).
    if (request.sort === 'oldest') filtered.reverse();
    const start = request.cursor ? 25 : 0;
    return {
      rows: filtered.slice(start, start + request.limit),
      nextCursor: filtered.length > start + request.limit ? 'after-25' : null,
      generation: 'v1',
      conversationCount: filtered.length,
      messageCount: filtered.reduce((n, g) => n + (request.unread ? g.unreadCount : g.messageCount), 0),
    };
  });
  resolve = vi.fn(async (request: InboxTargetRequest) =>
    gone
      ? null
      : {
          scope: request.scope,
          recordId: request.recordId,
          conversation: request.conversation ?? {
            source: request.scope.source ?? 'gmail',
            accountId: request.scope.accountId ?? 'G',
            identity: { kind: 'native', id: request.recordId },
          },
          key: request.conversation?.identity.id ?? request.recordId,
          qualifying: !request.context,
          latestId: 'latest',
          previousId: null,
          nextId: null,
          messageCount: 3,
        },
  );
  setRead = vi.fn(async () => {});
  threadFeed.props = null;
  chatThreads = vi.fn(async () => ({ items: [], nextCursor: null, total: 0, mentionCoverage: [] }));
  markChat = vi.fn(async () => ({ id: 'job', state: 'running', total: 3, processed: 0, skipped: 0, error: null }));
  inboxFilterCounts.accept([
    { source: 'gmail', accountId: 'G', all: 153, unread: 7, threadsWithNewReplies: 0, starred: 2, drafts: 0, sent: 0 },
  ]);
  setBriefForTests({
    ...navigationStubs,
    inspectionSummaries: async () => {
      if (failCoverage) throw Error('coverage offline');
      return summaries;
    },
    inboxAccountCounts: async (filter: { unread?: boolean } = {}) =>
      summaries.map((s) => ({ source: s.source, accountId: s.accountId, count: filter.unread ? 1 : s.count })),
    listSourceSyncStatus: async () => [],
    listInboxConversations: list,
    listPeopleFavoritesPage: favoritesPage,
    resolveInboxConversationTarget: resolve,
    setRecordRead: setRead,
    markChatConversationRead: markChat,
    chatThreads,
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  inboxFilterCounts.clear();
  vi.restoreAllMocks();
});
test('groups before paging and labels conversation counts separately from message filters', async () => {
  rows = Array.from({ length: 26 }, (_, i) => group('g' + i));
  summaries = [summary('gmail', 'G', 153)];
  await mount('/inbox?source=gmail&mode=standard');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(25);
  expect(text()).toContain('of 26 conversations');
  expect(listHead()).toBeUndefined();
  expect(resolve).not.toHaveBeenCalled();
  await click('[data-testid="page-next"]');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(1);
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ cursor: 'after-25', limit: 25 }));
});
// Value: protects=the one compact pager (compact-inbox-density-and-controls D10): a muted range label, icon buttons with
// their names, and the page number kept for assistive technology; fails_when=the visible label shows the page number
// again, the buttons lose their names or text returns to them; why_new=compact-inbox-density 4.4
test('the Standard pager shows the range with icon buttons and keeps the page number in its accessible label', async () => {
  rows = Array.from({ length: 26 }, (_, i) => group('g' + i));
  const base = list.getMockImplementation()!;
  list.mockImplementation(async (request: InboxConversationRequest) => ({
    ...(await base(request)),
    conversationCount: 23263,
  }));
  await mount('/inbox?source=gmail&mode=standard');
  const pager = host.querySelector('[data-testid="page-controls"]')!;
  const label = pager.querySelector('[data-testid="page-label"]')!;
  expect(label.querySelector('.inbox-pager__range')?.textContent).toBe('1–25 of 23,263 conversations');
  expect(label.querySelector('.brief-visually-hidden')?.textContent).toContain('Page 1 of 931');
  const previous = pager.querySelector<HTMLButtonElement>('[data-testid="page-previous"]')!,
    next = pager.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!;
  expect([previous.getAttribute('aria-label'), next.getAttribute('aria-label')]).toEqual([
    'Previous page',
    'Next page',
  ]);
  for (const button of [previous, next]) {
    expect(button.classList.contains('brief-ui-icon-button')).toBe(true);
    expect([...button.childNodes].every((node) => (node as Element).classList?.contains('brief-icon'))).toBe(true);
  }
  expect(previous.disabled).toBe(true);
  expect(next.disabled).toBe(false);
});
test('latest preview opens the exact older target and preserves stable group selection', async () => {
  rows = [group('conversation', 'gmail', 'G', 'attention-old')];
  await mount();
  await click('[data-inbox-record="conversation"]');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'attention-old', conversation: rows[0]!.conversation });
  expect(host.querySelector('[data-testid="url"]')?.textContent).toContain('record=attention-old');
  expect(host.querySelector('[data-inbox-record="conversation"]')?.getAttribute('aria-pressed')).toBe('true');
});
test('source change clears account and reader before reading another source', async () => {
  summaries.push(summary('imessage', 'M', 2));
  await mount('/inbox?source=gmail&account=G&record=old');
  await chooseSource('Messages');
  expect(host.querySelector('[data-testid="url"]')?.textContent).toBe('source=imessage&mode=standard');
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
  // A source with no account named lists all its accounts.
  const last = list.mock.calls.at(-1)![0] as InboxConversationRequest;
  expect([last.source, last.accountId]).toEqual(['imessage', undefined]);
});
test('Back, Forward, Close and Escape follow URL state and restore group focus', async () => {
  await mount();
  await click('[data-inbox-record="one"]');
  await act(async () => buttons('Back').click());
  await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
  expect(document.activeElement?.getAttribute('data-inbox-record')).toBe('one');
  await act(async () => buttons('Forward').click());
  expect(reader.requests.at(-1)?.recordId).toBe('one');
  await act(async () =>
    host
      .querySelector('[data-testid="reader-detail"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
});
test('legacy record links resolve outside the first page without eager preview inspection', async () => {
  await mount('/inbox?source=gmail&account=G&record=old-off-page');
  expect(resolve).toHaveBeenCalledWith({
    scope: { source: 'gmail', accountId: 'G', mode: 'standard', unread: false },
    recordId: 'old-off-page',
  });
  expect(reader.requests.at(-1)?.recordId).toBe('old-off-page');
});
// Value: protects=Close reader keeps the list the reader stood beside (an older message link without a mode reads in
// Standard); fails_when=closing such a reader drops the mode and the list turns into Prioritized; why_new=the
// Prioritized default (polish-inbox-and-brief-navigation) made a mode-less list address mean Prioritized
test('Close reader on a mode-less message link keeps the Standard list', async () => {
  await mount('/inbox?source=gmail&account=G&record=old-off-page');
  await click('[data-testid="inbox-close-reader"]');
  expect(url()).toBe('source=gmail&account=G&mode=standard');
  expect(host.querySelector('[aria-label="Inbox view"] [aria-selected="true"]')?.textContent).toBe('Standard');
});
test('invalid sources and forged group URL identities refuse the reader', async () => {
  await mount('/inbox?source=unknown&record=x');
  expect(resolve).not.toHaveBeenCalled();
  expect(text()).toContain('unavailable in the selected Inbox source');
});
test('mismatched or malformed group selection never relaxes a legacy link', async () => {
  await mount('/inbox?source=gmail&record=x&group=%7Bbad');
  expect(resolve).not.toHaveBeenCalled();
  expect(text()).toContain('unavailable in the selected Inbox source');
});
/** The toolbar's controls in DOM order: the View selector, Prioritized / Standard, Filters and Sort. */
const toolbarControls = (): Array<string | null> =>
  [
    ...host
      .querySelector('[data-testid="inbox-toolbar"]')!
      .querySelectorAll(
        '[data-testid="inbox-sources"], [aria-label="Inbox view"], [data-testid="inbox-filters-toggle"], [data-testid="inbox-sort"], [data-testid="inbox-attention-rules"]',
      ),
  ].map((el) => el.getAttribute('data-testid') ?? el.getAttribute('aria-label'));
test('orders the mode control, Sources, Filters and Sort below the title', async () => {
  await mount();
  expect(toolbarControls()).toEqual(['Inbox view', 'inbox-sources', 'inbox-filters-toggle', 'inbox-sort']);
  const toolbar = host.querySelector('[data-testid="inbox-toolbar"]')!;
  expect(toolbar.previousElementSibling?.querySelector('h1')?.textContent).toBe('Inbox');
  expect(toolbar.querySelector('[data-testid="inbox-view"]')).toBeNull();
  expect(toolbar.querySelector('[data-testid="inbox-refresh"]')).toBeNull();
  const panel = await openSources();
  expect(panel).toHaveLength(4);
  expect(document.querySelector('[data-testid="inbox-view"]')).not.toBeNull();
  expect(document.querySelector('[data-testid="inbox-refresh"]')).not.toBeNull();
});

test('every view keeps Sources and only All and Unread show Prioritized and Standard', async () => {
  for (const [path, prioritized] of [
    ['/inbox', true],
    ['/inbox/unread', true],
    ['/inbox/starred', false],
    ['/inbox/threads', false],
    ['/inbox/drafts', false],
  ] as const) {
    await mount(path);
    const toolbar = host.querySelector('[data-testid="inbox-toolbar"]')!;
    expect(!!toolbar.querySelector('[aria-label="Inbox view"]')).toBe(prioritized);
    expect(toolbar.querySelector('[data-testid="inbox-sources"]')).not.toBeNull();
    expect(toolbar.querySelector('[aria-label="Attention rules"]')).toBeNull();
  }
});

test('Filters holds People and Attachments and counts Sources while the row is closed', async () => {
  await mount('/inbox?only=email');
  const row = host.querySelector('[data-testid="inbox-filters-row"]')!;
  expect(row.querySelector('[data-testid="inbox-sources"]')).toBeNull();
  expect(row.querySelector('[data-testid="inbox-people"]')).not.toBeNull();
  await click('[data-testid="inbox-filters-toggle"]');
  expect(host.querySelector('[data-testid="inbox-filters-row"]')).toBeNull();
  expect(host.querySelector('[data-testid="inbox-sources"]')?.textContent).toContain('Email only');
  expect(host.querySelector('[data-testid="inbox-filters-toggle"]')?.getAttribute('aria-label')).toBe(
    'Filters, 1 active',
  );
  expect(host.querySelector('.brief-inbox__filters-count')?.textContent).toBe('1');
});
/** Chooses an order from the toolbar's Sort menu. */
async function chooseSort(label: string) {
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="inbox-sort"]')!;
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
    (item) => item.querySelector('.inbox-menu__label')?.textContent === label,
  )!;
  await act(async () => option.click());
}
const sortLabel = () => host.querySelector('[data-testid="inbox-sort"]')?.getAttribute('aria-label');
const requests = () => list.mock.calls.map(([request]) => request as InboxConversationRequest);
const pageNumber = () => host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page');
// Value: protects=Sort comes last in the toolbar, on All and Unread only (inbox-filters "Each Inbox view has its own
// address and list head", "Toolbar per view"); fails_when=Sort is drawn on Threads, Starred, Drafts or Sent, or out of
// order; why_new=harmonize-inbox-view-controls 7.1
test('Sort ends the toolbar on All and Unread and is absent from the other views', async () => {
  for (const [path, sorted] of [
    ['/inbox', true],
    ['/inbox/unread', true],
    ['/inbox/starred', false],
    ['/inbox/threads', false],
    ['/inbox/drafts', false],
    ['/inbox/sent', false],
  ] as const) {
    await mount(path);
    expect(toolbarControls()).toEqual(
      sorted
        ? ['Inbox view', 'inbox-sources', 'inbox-filters-toggle', 'inbox-sort']
        : ['inbox-sources', 'inbox-filters-toggle'],
    );
  }
});
// Value: protects=a Sort choice is saved and All reads in that order (spec "All and Unread lists can be sorted");
// fails_when=the choice is not saved, the trigger keeps the old name, or the list read omits `sort`;
// why_new=harmonize-inbox-view-controls 7.1
test('choosing Oldest first saves the order and reads All oldest first', async () => {
  const save = vi.fn(async (next: unknown) => next);
  Object.assign(brief(), { setInboxNavigation: save });
  await mount('/inbox?mode=standard');
  expect(sortLabel()).toContain('Newest');
  expect(requests().at(-1)).toMatchObject({ mode: 'standard', unread: false, sort: 'newest' });
  await chooseSort('Oldest');
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ sort: 'oldest' }));
  expect(sortLabel()).toContain('Oldest');
  expect(requests().at(-1)).toMatchObject({ mode: 'standard', unread: false, sort: 'oldest' });
});
// Value: protects=a saved Unread first reads Newest first on Unread and stays saved for All (spec "Saved Unread first
// on Unread"); fails_when=Unread sends `sort: 'unread'` (main refuses it with `unread: true`), its trigger names Unread
// first, or the saved value changes; why_new=harmonize-inbox-view-controls 7.1
test('a saved Unread first reads Unread newest first and keeps the saved order for All', async () => {
  const save = vi.fn(async (next: unknown) => next);
  Object.assign(brief(), {
    inboxNavigation: async () => ({
      choice: { kind: 'all' },
      filtersShown: true,
      filtersRowShown: true,
      sort: 'unread',
    }),
    setInboxNavigation: save,
  });
  await mount('/inbox/unread');
  expect(sortLabel()).toContain('Newest');
  const unreadReads = requests().filter((request) => request.unread);
  expect(unreadReads.length).toBeGreaterThan(0);
  for (const request of unreadReads) expect(request.sort).toBe('newest');
  expect(save).not.toHaveBeenCalled();
  await mount('/inbox');
  expect(sortLabel()).toContain('Unread');
  expect(requests().at(-1)).toMatchObject({ unread: false, sort: 'unread' });
});
// Value: protects=a Sort change returns the list to page 1, also when the user returns to an order already paged
// (spec "A change of Sort SHALL return the list to page 1"); fails_when=the list keeps or restores a later page;
// why_new=harmonize-inbox-view-controls 7.2
test('a Sort change returns the list to page 1', async () => {
  rows = Array.from({ length: 26 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?source=gmail', true);
  await click('[data-testid="page-next"]');
  expect(pageNumber()).toBe('2');
  await chooseSort('Oldest');
  expect(pageNumber()).toBe('1');
  expect(requests().at(-1)).toMatchObject({ sort: 'oldest' });
  expect(requests().at(-1)?.cursor).toBeUndefined();
  expect(host.querySelector('[data-inbox-record]')?.getAttribute('data-inbox-record')).toBe('item-25');
  await chooseSort('Newest');
  expect(pageNumber()).toBe('1');
  expect(host.querySelector('[data-inbox-record="item-0"]')).not.toBeNull();
});
// Value: protects=Prioritized orders inside each bucket (spec "In Prioritized, the order SHALL apply inside each
// section"); fails_when=a bucket reads without the chosen order; why_new=harmonize-inbox-view-controls 7.2
test('a Sort change reaches every Prioritized section', async () => {
  await mount('/inbox?mode=prioritized');
  list.mockClear();
  await chooseSort('Oldest');
  const buckets = new Set(
    requests()
      .filter((request) => request.sort === 'oldest' && request.mode === 'prioritized')
      .map((request) => request.bucket),
  );
  expect(buckets).toEqual(new Set(['attention', 'caught-up', 'muted']));
  expect(requests().some((request) => request.sort !== 'oldest')).toBe(false);
});
// Value: protects=a Sort change returns a collapsed bucket to page 1 too, when it opens later (spec "A change of Sort
// SHALL return the list to page 1"); fails_when=Muted by rule restores a page of the new order saved earlier in the
// visit; why_new=harmonize-inbox-view-controls 7.2 fix round 1
test('a Sort change while Muted by rule is collapsed opens it on page 1', async () => {
  rows = Array.from({ length: 30 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?mode=prioritized', true);
  const muted = '[data-testid="inbox-muted-bucket"]';
  const toggle = `${muted} h2 .brief-inbox__bucket-toggle`;
  const mutedPage = () => host.querySelector(`${muted} [data-testid="page-label"]`)?.getAttribute('data-page');
  await click(toggle);
  await chooseSort('Oldest');
  await click(`${muted} [data-testid="page-next"]`);
  expect(mutedPage()).toBe('2');
  await click(toggle);
  expect(host.querySelector('[data-testid="inbox-muted-list"]')).toBeNull();
  await chooseSort('Newest');
  await chooseSort('Oldest');
  await click(toggle);
  expect(mutedPage()).toBe('1');
});
// Value: protects=the reader keeps the selected conversation when it is not on the new page 1 (spec "A change of Sort
// SHALL keep the selected item open in the reader"; Review Focus 7.2); fails_when=a Sort change closes, re-resolves or
// replaces the reader; why_new=harmonize-inbox-view-controls 7.2
test('a Sort change keeps the open conversation in the reader when it leaves page 1', async () => {
  rows = Array.from({ length: 30 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?source=gmail', true);
  await click('[data-inbox-record="item-3"]');
  const resolved = resolve.mock.calls.length;
  const session = reader.sessionKeys.at(-1);
  await chooseSort('Oldest');
  expect(pageNumber()).toBe('1');
  // Oldest first puts item-3 on page 2 (the mock's 30 groups reversed).
  expect(host.querySelector('[data-inbox-record="item-3"]')).toBeNull();
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('item-3');
  expect(url()).toContain('record=item-3');
  expect(resolve.mock.calls.length).toBe(resolved);
  expect(reader.sessionKeys.at(-1)).toBe(session);
});
// Value: protects=closing the row saves it closed and the list head still names the scope (spec "Closed row keeps the
// scope visible"); fails_when=the closed row is not saved or hides the choice; why_new=harmonize-inbox-view-controls 3.2
test('closing the Filters row saves it closed and keeps the list head naming the choice', async () => {
  const save = vi.fn(async (next: unknown) => next);
  Object.assign(brief(), { setInboxNavigation: save });
  await mount('/inbox?only=email');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-filters-toggle"]')!.click());
  expect(host.querySelector('[data-testid="inbox-filters-row"]')).toBeNull();
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ filtersRowShown: false }));
  expect(host.querySelector('[data-testid="inbox-filters-toggle"]')?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-testid="inbox-sources"]')?.textContent).toContain('Email only');
});
// Value: protects=Clear filters returns every filter to All sources (spec "Clear filters"); fails_when=Clear filters
// leaves the source choice or is offered with nothing to clear; why_new=harmonize-inbox-view-controls 3.2
test('Clear filters sets All sources', async () => {
  await mount('/inbox?only=messaging');
  const clear = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-filters-row"] button')].find(
    (b) => b.textContent === 'Clear filters',
  )!;
  await act(async () => clear.click());
  expect(host.querySelector('[data-testid="inbox-sources"] .brief-inbox__source-text')?.textContent).toBe(
    'All sources',
  );
  expect(host.querySelector('[data-testid="inbox-filters-toggle"]')?.getAttribute('aria-label')).toBe('Filters');
  expect(host.querySelector('.brief-inbox__filters-count')).toBeNull();
});
// Value: protects=the toolbar holds no Attention rules button; the People popup takes the entry (inbox-filters
// "Attention rules from the toolbar"); fails_when=the toolbar icon button returns; why_new=compact-inbox-density 1.3
test('the Inbox toolbar holds no Attention rules link', async () => {
  await mount('/inbox?mode=prioritized');
  expect(host.querySelector('[data-testid="inbox-toolbar"] a[href="/contacts?view=attention"]')).toBeNull();
  expect(host.querySelector('[data-testid="inbox-attention-rules"]')).toBeNull();
});
test.each(['/inbox', '/inbox/unread'])(
  'a mode-less visit to %s opens Prioritized without the introductory copy',
  async (path) => {
    await mount(path);
    const selectedMode = host.querySelector('[aria-label="Inbox view"] [aria-selected="true"]');
    expect(selectedMode?.textContent).toBe('Prioritized');
    expect(host.querySelector('[data-testid="inbox-attention-bucket"]')).not.toBeNull();
    expect(text()).not.toContain('A message waits in Needs your attention until you reply or mark it done.');
  },
);

test.each([
  '/inbox?mode=standard',
  '/inbox?source=gmail&record=one',
  '/inbox?source=gmail&record=one&bucket=attention',
])('%s opens Standard', async (path) => {
  await mount(path);
  expect(host.querySelector('[aria-label="Inbox view"] [aria-selected="true"]')?.textContent).toBe('Standard');
  expect(requests().some((request) => request.mode === 'prioritized')).toBe(false);
});

test('a filtered view never reads Prioritized buckets, whatever the address says', async () => {
  // Threads reads its feed and no grouped list; Starred reads its own list and no grouped one.
  await mount('/inbox/threads?mode=prioritized');
  expect(chatThreads).toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(host.querySelector('[aria-label="Inbox view"]')).toBeNull();
  const starred = vi.fn(async () => ({
    rows: [],
    nextCursor: null,
    generation: 'g',
    conversationCount: 0,
    messageCount: 0,
    unknownSources: [],
  }));
  Object.assign(brief(), { inboxStarred: starred });
  await mount('/inbox/starred?mode=prioritized');
  expect(starred).toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
});
// Value: protects=K19 and Review Focus 4, Threads under a mail choice reads no feed and no grouped list, and a
// thread opens its root in the Inbox reader under the Threads view (K20); fails_when=Email only reads the feed, the
// opened thread loses its record, conversation or choice, or the reader resolves outside Threads;
// why_new=consolidate-inbox-filters 6.7; seam=the page's Threads branch and reader request
test('Threads: Email only reads nothing; opening a thread selects its root in the reader under the Threads view', async () => {
  await mount('/inbox/threads?only=email');
  expect(text()).toContain('Mail threads stay together in their conversation in Inbox.');
  expect(chatThreads).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  await act(async () => buttons('Show Messaging only').click());
  expect(path()).toBe('/inbox/threads');
  expect(url()).toBe('only=messaging');
  expect(chatThreads).toHaveBeenCalledWith({ scope: { sources: ['slack', 'imessage'], accountIds: [] } });
  expect(listHead()).toContain('with new replies');
  const thread = { source: 'slack', accountId: 'S', nativeConversationId: 'C1', parentId: 'p1' };
  await act(async () => threadFeed.props.onOpen(thread, 'slack:root-record'));
  const params = new URLSearchParams(url()!);
  expect(path()).toBe('/inbox/threads');
  expect(params.get('only')).toBe('messaging');
  expect(params.get('record')).toBe('slack:root-record');
  expect(JSON.parse(params.get('group')!)).toEqual({
    source: 'slack',
    accountId: 'S',
    identity: { kind: 'native', id: 'C1' },
  });
  expect(reader.requests.at(-1)).toEqual({
    scope: expect.objectContaining({ view: 'threads', group: 'messaging', mode: 'standard', unread: false }),
    recordId: 'slack:root-record',
    conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'C1' } },
  });
  expect(list).not.toHaveBeenCalled();
});
test('the list head uses the default date range instead of the source unread total', async () => {
  rows = Array.from({ length: 3 }, (_, i) => group('g' + i, 'gmail', 'G', 'target' + i, 3));
  seedUnread([['gmail', 'G', 13]]);
  await mount('/inbox/unread?source=gmail&mode=standard');
  const head = host.querySelector('[data-testid="inbox-list-head"]')!;
  // Unread is a filter of All (move-unread-starred-to-filters): the title stays Inbox.
  expect(head.querySelector('h1')?.textContent).toBe('Inbox');
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Gmail · 3 conversations · 9 unread messages');
  expect(sidebarUnread()).toBe('13');
});
/** Prioritized reads, one page per bucket: `attention` and `muted` hold their own conversations. */
/**
 * The generation a write moves, as main's attention generation moves on a rule save, a Done mark or a conversation
 * rule: the count of those writes made so far.
 */
const writesMade = (): number =>
  ['setContactAttention', 'setConversationDone', 'undoConversationDone', 'setConversationAttention'].reduce(
    (n, name) =>
      n + ((brief() as unknown as Record<string, { mock?: { calls: unknown[] } }>)[name]?.mock?.calls.length ?? 0),
    0,
  );
function bucketPages(buckets: {
  attention: InboxConversationRow[];
  'caught-up'?: InboxConversationRow[];
  muted: InboxConversationRow[];
}): void {
  list.mockImplementation(async (request: InboxConversationRequest): Promise<InboxConversationPage> => {
    const generation = `g${writesMade()}`;
    // As main does (decodeInboxGroupCursor): a cursor minted under another generation is refused.
    if (request.cursor && request.cursor !== `after-25@${generation}`) throw new Error('inbox-conversations-changed');
    const held = (request.bucket ? (buckets[request.bucket] ?? []) : [...buckets.attention, ...buckets.muted]).filter(
      (g) => !request.unread || g.unreadCount > 0,
    );
    // Each section pages on its own cursor (page 2 starts at 25).
    const start = request.cursor ? 25 : 0;
    return {
      rows: held.slice(start, start + request.limit),
      nextCursor: held.length > start + request.limit ? `after-25@${generation}` : null,
      generation,
      conversationCount: held.length,
      messageCount: held.reduce((n, g) => n + (request.unread ? g.unreadCount : g.messageCount), 0),
    };
  });
  // A section's target resolves only while its conversation is in that section, as main's does.
  const base = resolve.getMockImplementation()!;
  resolve.mockImplementation(async (request: InboxTargetRequest) => {
    const bucket = request.scope.mode === 'prioritized' ? request.scope.bucket : undefined;
    const key = JSON.stringify(request.conversation);
    const held =
      bucket && request.conversation
        ? (buckets[bucket] ?? []).find((g) => JSON.stringify(g.conversation) === key)
        : undefined;
    if (bucket && request.conversation && !held) return null;
    const target = await base(request);
    // The target carries its record's facts as they are now (main's recordAttention).
    return target && held ? { ...target, attention: held.targetAttention ?? null } : target;
  });
}
// Value: protects=Prioritized Unread's head states the full D8 line, conversations included (spec "Scope is stated" is
// the Prioritized case): the conversations it lists, Needs your attention's own total; fails_when=Prioritized drops the
// conversation count, or counts the collapsed Muted by rule bucket's conversations as listed; why_new=task-3 review 1
test('Prioritized keeps the scope and its message count in the list head', async () => {
  bucketPages({
    attention: [group('a1', 'gmail', 'G', 'a1', 3), group('a2', 'gmail', 'G', 'a2', 3)],
    muted: [group('m1')],
  });
  await mount('/inbox/unread?mode=prioritized');
  expect(host.querySelector('[data-testid="inbox-list-head"] h1')?.textContent).toBe('Inbox');
  expect(listHead()).toBe(
    'Only unread messages in Inbox · Prioritized · All sources · 2 conversations need attention · 7 unread messages',
  );
});
// ─── Prioritized by turn (prioritized-attention-by-turn group 6) ───────────────────────────────────────────────────
const section = (bucket: string) => host.querySelector<HTMLElement>(`[data-testid="inbox-${bucket}-bucket"]`)!;
const sectionToggle = (bucket: string) =>
  section(bucket).querySelector<HTMLButtonElement>('h2 .brief-inbox__bucket-toggle')!;
const sectionSummary = (bucket: string) =>
  section(bucket).querySelector('.brief-inbox__bucket-summary')?.textContent ?? '';
const pageRequests = (bucket: string) =>
  requests().filter((request) => request.bucket === bucket && request.limit === 25);

test('a date preset rereads every Prioritized section with Favorites in scope', async () => {
  bucketPages({ attention: [group('a1')], 'caught-up': [group('c1')], muted: [group('m1')] });
  await mount('/inbox?mode=prioritized&people=favorites');
  const filter = '[data-testid="inbox-date-range"]';
  expect(host.querySelector(filter)?.textContent).toContain('Last 30 days');
  const original = requests().find((request) => request.bucket === 'attention')?.dateBounds;
  list.mockClear();
  await click(filter);
  const lastYear = [...document.body.querySelectorAll('button')].find((button) => button.textContent === 'Last year')!;
  await act(async () => lastYear.click());
  expect(host.querySelector(filter)?.textContent).toContain('Last year');
  expect(new Set(requests().map((request) => request.bucket))).toEqual(new Set(['attention', 'caught-up', 'muted']));
  for (const request of requests()) {
    expect(request.favorites).toBe(true);
    expect(request.dateBounds).toBeDefined();
    expect(request.dateBounds).not.toEqual(original);
  }
});
// Value: protects=Prioritized shows three sections in the spec's order, For your information collapsed and unread
// until opened, each paging on its own cursor, and the list head naming the waiting count (inbox-attention "Attention
// results are scoped, bounded and explainable", "One name on all surfaces"); fails_when=For your information is
// missing, open by default, reads a page while collapsed, shares a cursor, the head drops the waiting count, or a
// rendered text or label still names the old section; why_new=prioritized-attention-by-turn 6.1, add-inbox-priorities 6.1
test('Prioritized shows Needs your attention, For your information and Muted by rule, each paged on its own', async () => {
  bucketPages({
    attention: [group('a1'), group('a2')],
    'caught-up': Array.from({ length: 30 }, (_, i) => group(`c${i}`)),
    muted: [group('m1')],
  });
  await mount('/inbox?mode=prioritized', true);
  expect(
    [...host.querySelectorAll('[data-testid$="-bucket"] .brief-inbox__bucket-title')].map((el) => el.textContent),
  ).toEqual(['Needs your attention', 'For your information', 'Muted by rule']);
  expect(section('caught-up').getAttribute('aria-label')).toBe('For your information');
  expect(sectionSummary('attention')).toBe('2 waiting for you · 6 messages');
  expect(sectionSummary('caught-up')).toBe('30 conversations · 90 messages');
  expect(sectionSummary('muted')).toBe('1 conversation · 3 messages');
  expect(section('attention').querySelector('.brief-inbox__bucket-head .inbox-pager__range')?.textContent).toBe(
    '1–2 conversations',
  );
  expect(section('attention').querySelector('[data-testid="page-next"]')).toBeNull();
  expect(section('muted').querySelector('.brief-inbox__bucket-count')?.textContent).toBe('1 conversation');
  expect(listHead()).toBeUndefined();
  // For your information (id caught-up) starts collapsed: its count is read, never a page.
  expect(sectionToggle('caught-up').getAttribute('aria-expanded')).toBe('false');
  expect(section('caught-up').querySelector('.brief-inbox__bucket-count')?.textContent).toBe('30 conversations');
  expect(section('caught-up').querySelector('[data-testid="page-controls"]')).toBeNull();
  expect(pageRequests('caught-up')).toHaveLength(0);
  expect(requests().some((request) => request.bucket === 'caught-up' && request.limit === 1)).toBe(true);
  expect(section('caught-up').querySelector('[data-inbox-record]')).toBeNull();
  await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
  expect(sectionToggle('caught-up').getAttribute('aria-expanded')).toBe('true');
  expect(section('caught-up').querySelectorAll('[data-inbox-record]')).toHaveLength(25);
  const pager = section('caught-up').querySelector('.brief-inbox__bucket-head [data-testid="page-controls"]');
  expect(pager?.querySelector('.inbox-pager__range')?.textContent).toBe('1–25 conversations');
  expect(section('caught-up').querySelector('.brief-inbox__bucket-count')).toBeNull();
  expect(sectionToggle('caught-up').contains(pager)).toBe(false);
  await click('[data-testid="inbox-caught-up-bucket"] [data-testid="page-next"]');
  expect(pageRequests('caught-up').at(-1)).toMatchObject({ cursor: 'after-25@g0' });
  expect(section('caught-up').querySelectorAll('[data-inbox-record]')).toHaveLength(5);
  expect(pager?.querySelector('.inbox-pager__range')?.textContent).toBe('26–30 conversations');
  expect(sectionToggle('caught-up').getAttribute('aria-expanded')).toBe('true');
  expect(section('attention').querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('1');
  expect(pageRequests('attention').some((request) => request.cursor)).toBe(false);
  expect(
    section('caught-up').querySelector('nav[aria-label="For your information conversations pages"]'),
  ).not.toBeNull();
  await click('[data-testid="inbox-muted-bucket"] h2 .brief-inbox__bucket-toggle');
  expect(section('muted').querySelector('.brief-inbox__bucket-head .inbox-pager__range')?.textContent).toBe(
    '1–1 conversations',
  );
  expect(section('muted').querySelector('[data-testid="page-next"]')).toBeNull();
  // No surface says the old name: not the text, and not a label, title or description.
  const said = [
    host.textContent ?? '',
    ...[...host.querySelectorAll('[aria-label], [title], [aria-description]')].flatMap((el) =>
      ['aria-label', 'title', 'aria-description'].map((name) => el.getAttribute(name) ?? ''),
    ),
  ];
  expect(said.filter((text) => /caught up/i.test(text))).toEqual([]);
});
// Value: protects=a lower section that the user opens from its pinned header scrolls to the top of the pane once its
// rows are in (add-inbox-priorities D11); fails_when=opening does not scroll, scrolls before the rows arrive, scrolls the
// section element (no box under display: contents), moves focus, or scrolls again on a collapse, a page change, a
// refresh or an open whose first row already shows; why_new=add-inbox-priorities 6.5
test('opening a lower section from its header scrolls its header to the top once, only when its rows are out of view', async () => {
  bucketPages({
    attention: [group('a1')],
    'caught-up': Array.from({ length: 30 }, (_, i) => group(`c${i}`)),
    muted: [group('m1')],
  });
  const scrolls: { target: Element; options: unknown }[] = [];
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value(this: Element, options?: unknown) {
      scrolls.push({ target: this, options });
    },
  });
  // The pane shows 0 to 500; a row box at 900 lies below it, out of view.
  let rowTop = 900;
  const box = (top: number, height: number) =>
    ({ top, bottom: top + height, left: 0, right: 0, width: 0, height, x: 0, y: top }) as DOMRect;
  const rect = Element.prototype.getBoundingClientRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('.brief-inbox__prioritized')) return box(0, 500);
    return this.matches('.brief-inbox__list > li') ? box(rowTop, 60) : rect.call(this);
  });
  try {
    await mount('/inbox?mode=prioritized', true);
    const toggle = sectionToggle('caught-up');
    toggle.focus();
    await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
    expect(section('caught-up').querySelectorAll('[data-inbox-record]')).toHaveLength(25);
    expect(scrolls).toHaveLength(1);
    expect(scrolls[0]!.target).toBe(section('caught-up').querySelector('.brief-inbox__bucket-head'));
    expect(scrolls[0]!.options).toEqual({ block: 'start', behavior: 'auto' });
    expect(document.activeElement).toBe(toggle);
    // The section's own updates do not scroll: a page change and a refresh of the open page.
    await click('[data-testid="inbox-caught-up-bucket"] [data-testid="page-next"]');
    expect(section('caught-up').querySelectorAll('[data-inbox-record]')).toHaveLength(5);
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, 1));
    });
    expect(scrolls).toHaveLength(1);
    // A collapse does not scroll.
    await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
    expect(sectionToggle('caught-up').getAttribute('aria-expanded')).toBe('false');
    expect(scrolls).toHaveLength(1);
    // An open whose first row already shows in the pane does not scroll.
    rowTop = 0;
    await click('[data-testid="inbox-muted-bucket"] h2 .brief-inbox__bucket-toggle');
    expect(section('muted').querySelectorAll('[data-inbox-record]')).toHaveLength(1);
    expect(scrolls).toHaveLength(1);
  } finally {
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  }
});
// Value: protects=a For your information row opens under its own section through the address and back (6.1: readKey,
// chosenOf, the URL parameter and the restore anchor); fails_when=the reader resolves a For your information row under
// Needs your attention, or a direct address to that section loses its section; why_new=prioritized-attention-by-turn 6.1
test('a For your information row opens under its own section, and its address keeps the section', async () => {
  bucketPages({ attention: [group('a1')], 'caught-up': [group('c1', 'gmail', 'G', 'c1-target')], muted: [] });
  await mount('/inbox?mode=prioritized', true);
  await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
  await click('[data-inbox-record="c1"]');
  expect(new URLSearchParams(url()!).get('bucket')).toBe('caught-up');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'c1-target', scope: { bucket: 'caught-up' } });
  await click('[data-testid="inbox-close-reader"]');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 1)));
  expect(document.activeElement?.getAttribute('data-inbox-record')).toBe('c1');
  const conversation = encodeURIComponent(JSON.stringify(group('c1').conversation));
  await mount(`/inbox?mode=prioritized&bucket=caught-up&record=c1-target&group=${conversation}`);
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'c1-target', scope: { bucket: 'caught-up' } });
});
// Value: protects=inbox-attention "One name on all surfaces" for the second section's four states: counts unavailable,
// page unavailable, loading and empty each say For your information in the wording the spec fixes; fails_when=a state
// keeps an old wording or drops the section name; why_new=add-inbox-priorities 6.1 review, carried into 6.2
test('For your information names itself in its counts-unavailable, unavailable, loading and empty states', async () => {
  let state: 'fail' | 'hang' | 'empty' = 'fail';
  list.mockImplementation(async (request: InboxConversationRequest): Promise<InboxConversationPage> => {
    if (request.bucket === 'caught-up' && state === 'fail') throw new Error('reader-unavailable');
    if (request.bucket === 'caught-up' && state === 'hang' && request.limit !== 1) return new Promise(() => undefined);
    return { rows: [], nextCursor: null, generation: 'g0', conversationCount: 0, messageCount: 0 };
  });
  const sectionText = () => section('caught-up').textContent ?? '';
  const openSection = async () => {
    if (sectionToggle('caught-up').getAttribute('aria-expanded') === 'false')
      await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
  };
  await mount('/inbox?mode=prioritized', true);
  expect(section('caught-up').querySelector('[role="alert"]')?.textContent).toContain(
    'Conversation counts in For your information are unavailable.',
  );
  await openSection();
  expect(sectionText()).toContain('Items for your information are unavailable.');
  state = 'hang';
  await mount('/inbox?mode=prioritized', true);
  await openSection();
  expect(section('caught-up').querySelector('[role="status"]')?.textContent).toBe(
    'Loading items for your information…',
  );
  state = 'empty';
  await mount('/inbox?mode=prioritized', true);
  await openSection();
  expect(section('caught-up').querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No items for your information for this selection.',
  );
});

const senderAlways = { label: 'Anna', level: 'always', type: 'sender', source: { kind: 'favorites' } } as const;
const directAlways = { label: 'Direct messages', level: 'always', type: 'direct' } as const;
const waitingAttention = (extra: Partial<RecordAttention> = {}): RecordAttention => ({
  bucket: 'attention',
  reasons: [senderAlways, directAlways],
  deciding: { kind: 'sender', reason: senderAlways },
  sender: { contactIds: ['c-anna'], name: 'Anna' },
  incomplete: false,
  priorities: [],
  ...extra,
});
/** A Prioritized row with its target's attention, as main lists it. */
const attended = (id: string, attention: RecordAttention, timestamp = 2): InboxConversationRow => {
  const row = group(id);
  return { ...row, representative: { ...row.representative, timestamp }, targetAttention: attention };
};
const favoriteAnna: ContactAttention = {
  level: 'always',
  explicit: false,
  source: { kind: 'favorites' },
  inherited: { level: 'always', source: { kind: 'favorites' } },
};
/** Anna's Contact as getContact reads it, and the sender writes the page makes. */
function annaContact(initial: ContactAttention = favoriteAnna) {
  const state = { attention: initial };
  const getContact = vi.fn(async (id: string) =>
    id === 'c-anna' ? { id, displayName: 'Anna', attention: state.attention } : null,
  );
  const setContactAttention = vi.fn(async (_id: string, _level: string | null) => ({ contactId: 'c-anna' }));
  Object.assign(brief(), { getContact, setContactAttention });
  return { state, getContact, setContactAttention };
}
async function openRowMore(key: string) {
  const button = host.querySelector<HTMLButtonElement>(`[data-row-id="${key}"] [data-testid="inbox-row-more"]`)!;
  if (button.getAttribute('aria-expanded') === 'true') return;
  await act(async () => {
    button.focus();
    button.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}
const rowAction = (testId: string) => document.querySelector<HTMLElement>(`.inbox-row-menu [data-testid="${testId}"]`);
async function runRowAction(key: string, testId: string) {
  await openRowMore(key);
  await act(async () => rowAction(testId)!.click());
  await settle();
}

/** Done for now is a button on a waiting row's first line, before the date; it is not in the More menu. */
const rowDone = (key: string) =>
  host.querySelector<HTMLButtonElement>(`[data-row-id="${key}"] button[data-testid="inbox-row-done"]`);
async function clickRowDone(key: string) {
  await act(async () => rowDone(key)!.click());
  await settle();
}

/** The Brief star is a button on the row itself, beside the date; it is not in the More menu. */
async function clickRowStar(key: string) {
  const star = host.querySelector<HTMLButtonElement>(`[data-row-id="${key}"] button[data-testid="inbox-row-star"]`)!;
  await act(async () => star.click());
  await settle();
}

/**
 * setConversationDone and undoConversationDone as main answers them: each mark replaces the value before it, and Undo
 * takes back the last mark (add-inbox-priorities D8). A done conversation that would wait is in no section (main's
 * `doneHidden`): it leaves Needs your attention and does not join For your information. Each conversation keeps its own
 * mark, and Undo puts the row back at its place.
 */
function doneMarks(buckets: { attention: InboxConversationRow[]; 'caught-up': InboxConversationRow[] }) {
  type Mark = {
    stored: number | null;
    previous: number | null;
    hidden: { row: InboxConversationRow; at: number } | null;
  };
  const marks = new Map<string, Mark>();
  const idOf = (conversation: InboxConversationRef) => JSON.stringify(conversation);
  const setConversationDone = vi.fn(
    async ({ conversation, through }: { conversation: InboxConversationRef; through: number | null }) => {
      const mark = marks.get(idOf(conversation)) ?? { stored: null, previous: null, hidden: null };
      const replaced = mark.stored;
      mark.previous = mark.stored;
      mark.stored = through;
      const at = buckets.attention.findIndex((g) => idOf(g.conversation) === idOf(conversation));
      if (through !== null && at >= 0) {
        mark.hidden = { row: buckets.attention[at]!, at };
        buckets.attention = buckets.attention.filter((_, i) => i !== at);
      }
      marks.set(idOf(conversation), mark);
      return { replaced };
    },
  );
  const undoConversationDone = vi.fn(async (conversation: InboxConversationRef) => {
    const mark = marks.get(idOf(conversation));
    if (!mark) return null;
    mark.stored = mark.previous;
    mark.previous = null;
    if (mark.stored === null && mark.hidden) {
      const { row, at } = mark.hidden;
      buckets.attention = [...buckets.attention.slice(0, at), row, ...buckets.attention.slice(at)];
      mark.hidden = null;
    }
    return mark.stored;
  });
  Object.assign(brief(), { setConversationDone, undoConversationDone });
  return { setConversationDone, undoConversationDone };
}
// Value: protects=scenarios "Done without a reply" and "Pointer on a row": each waiting row has a Done for now button
// and More offers no Done; Done marks through the newest message the row shows, the row leaves Needs your attention
// with no reload, For your information keeps its count, nothing is read, no reader opens, and the notice says the
// conversation is done with Undo; fails_when=Done stays in More, the row joins For your information, the counts do not
// move, a read is written, the conversation opens, or the notice names a move; why_new=prioritized-attention-by-turn
// 6.7, add-inbox-priorities 6.2
test('Done for now on the row marks the conversation done, keeps For your information and opens nothing', async () => {
  const buckets = {
    attention: [attended('a1', waitingAttention(), 1_700_000_000_123), attended('a2', waitingAttention())],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const { setConversationDone } = doneMarks(buckets);
  const markInboxConversationRead = vi.fn();
  Object.assign(brief(), { markInboxConversationRead });
  await mount('/inbox?mode=prioritized');
  expect(sectionSummary('attention')).toBe('2 waiting for you · 6 messages');
  expect(sectionSummary('caught-up')).toBe('0 conversations · 0 messages');
  expect(rowDone('a1')?.getAttribute('aria-label')).toMatch(/^Done for now: /);
  expect(rowDone('a2')).not.toBeNull();
  await openRowMore('a1');
  expect(rowAction('inbox-quick-done')).toBeNull();
  expect(rowAction('inbox-quick-mute')).not.toBeNull();
  await act(async () =>
    document
      .querySelector<HTMLElement>('.inbox-row-menu')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
  );
  await clickRowDone('a1');
  expect(setConversationDone).toHaveBeenCalledWith({
    conversation: group('a1').conversation,
    through: 1_700_000_000_123,
  });
  expect(section('attention').querySelector('[data-row-id="a1"]')).toBeNull();
  expect(sectionSummary('attention')).toBe('1 waiting for you · 3 messages');
  expect(sectionSummary('caught-up')).toBe('0 conversations · 0 messages');
  expect(toasts.map((toast) => [toast.message, toast.action?.label])).toEqual([['Conversation marked done', 'Undo']]);
  expect(url()).not.toContain('record=');
  expect(setRead).not.toHaveBeenCalled();
  expect(markInboxConversationRead).not.toHaveBeenCalled();
});

// Value: protects=scenario "A row that does not wait": a row in For your information or in Muted by rule shows no Done
// for now button, and its More offers no Done either; fails_when=either section draws Done; why_new=add-inbox-priorities
// 6.2
test('rows in For your information and Muted by rule show no Done for now', async () => {
  bucketPages({
    attention: [attended('a1', waitingAttention())],
    'caught-up': [attended('c1', waitingAttention({ bucket: 'caught-up' }))],
    muted: [attended('m1', waitingAttention({ bucket: 'muted' }))],
  });
  annaContact();
  await mount('/inbox?mode=prioritized');
  await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
  await click('[data-testid="inbox-muted-bucket"] h2 .brief-inbox__bucket-toggle');
  expect(section('caught-up').querySelector('[data-row-id="c1"]')).not.toBeNull();
  expect(section('muted').querySelector('[data-row-id="m1"]')).not.toBeNull();
  expect(rowDone('a1')).not.toBeNull();
  expect(rowDone('c1')).toBeNull();
  expect(rowDone('m1')).toBeNull();
  for (const key of ['c1', 'm1']) {
    await openRowMore(key);
    expect(rowAction('inbox-quick-done')).toBeNull();
    expect(rowAction('inbox-quick-mute')).not.toBeNull();
    await act(async () =>
      document
        .querySelector<HTMLElement>('.inbox-row-menu')!
        .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })),
    );
    await settle();
  }
});

// Value: protects=scenario "Undo": Undo takes back the Done through main (add-inbox-priorities D8) and the row returns
// with the same waiting count; fails_when=Undo writes a mark itself or the count does not return; why_new=6.7, 4.5
test('Undo after Done restores the previous mark and the waiting count', async () => {
  const buckets = {
    attention: [attended('a1', waitingAttention(), 50), attended('a2', waitingAttention())],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const { setConversationDone, undoConversationDone } = doneMarks(buckets);
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  await act(async () => toasts.at(-1)!.action!.run());
  expect(undoConversationDone.mock.calls).toEqual([[group('a1').conversation]]);
  expect(setConversationDone).toHaveBeenCalledTimes(1);
  expect(sectionSummary('attention')).toBe('2 waiting for you · 6 messages');
  expect(section('attention').querySelector('[data-row-id="a1"]')).not.toBeNull();
});

// Value: protects=Review focus 5: a second Done replaces the first mark, its Undo asks main to take back that Done (main
// restores the value it replaced, add-inbox-priorities D8), and a double click is one write; fails_when=Undo writes a
// mark itself, or a double click writes twice; why_new=prioritized-attention-by-turn 6.7, add-inbox-priorities 4.5
test('a second Done and its Undo take back that Done through main; a double click writes once', async () => {
  const buckets = {
    attention: [attended('a1', waitingAttention(), 10)],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  let stored: number | null = null;
  let release: () => void = () => undefined;
  const setConversationDone = vi.fn(
    ({ through }: { through: number | null }) =>
      new Promise<{ replaced: number | null }>((resolve) => {
        release = () => {
          const replaced = stored;
          stored = through;
          resolve({ replaced });
        };
      }),
  );
  const undoConversationDone = vi.fn(async () => 10);
  Object.assign(brief(), { setConversationDone, undoConversationDone });
  await mount('/inbox?mode=prioritized');
  // The row stays listed (a newer message arrived): Done twice, the second one while the first still runs is ignored.
  await clickRowDone('a1');
  await clickRowDone('a1');
  expect(setConversationDone).toHaveBeenCalledTimes(1);
  // A newer message arrived before the re-read that follows the first Done.
  buckets.attention = [attended('a1', waitingAttention(), 20)];
  await act(async () => release());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  await clickRowDone('a1');
  await act(async () => release());
  expect(setConversationDone.mock.calls.map(([request]) => request.through)).toEqual([10, 20]);
  expect(toasts).toHaveLength(2);
  await act(async () => toasts[1]!.action!.run());
  expect(undoConversationDone.mock.calls).toEqual([[group('a1').conversation]]);
  expect(setConversationDone).toHaveBeenCalledTimes(2);
});

// Value: protects=scenario "The mark cannot be saved": the row stays and an error the user can act on shows; Retry
// writes again; fails_when=the row leaves, a toast claims the move, or no Retry is offered; why_new=6.7
test('a Done that cannot be saved keeps the row and offers Retry', async () => {
  const buckets = {
    attention: [attended('a1', waitingAttention())],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const setConversationDone = vi.fn().mockRejectedValueOnce(new Error('reader-unavailable'));
  setConversationDone.mockResolvedValue({ replaced: null });
  Object.assign(brief(), { setConversationDone });
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  expect(section('attention').querySelector('[data-row-id="a1"]')).not.toBeNull();
  const alert = host.querySelector('[data-testid="inbox-row-action-error"]');
  expect(alert?.getAttribute('role')).toBe('alert');
  expect(alert?.textContent).toContain('Could not mark this conversation done.');
  expect(alert?.textContent).toContain('reader-unavailable');
  expect(toasts).toEqual([]);
  await act(async () => [...alert!.querySelectorAll('button')].find((b) => b.textContent === 'Retry')!.click());
  expect(setConversationDone).toHaveBeenCalledTimes(2);
  expect(host.querySelector('[data-testid="inbox-row-action-error"]')).toBeNull();
});

// Value: protects=scenario "Mute one conversation" and Open Contact: Mute sets an explicit Never for this conversation
// only, Open Contact opens the sender's Contact page, and a row with no sender says why Open Contact is unavailable;
// fails_when=Mute writes the sender's setting, or Open Contact opens the conversation; why_new=6.7
test('Mute conversation sets a Never rule for the conversation; Open Contact opens the sender', async () => {
  bucketPages({
    attention: [attended('a1', waitingAttention()), attended('a2', waitingAttention({ sender: null }))],
    muted: [],
  });
  const anna = annaContact();
  const setConversationAttention = vi.fn(async () => undefined);
  Object.assign(brief(), { setConversationAttention });
  await mount('/inbox?mode=prioritized', true);
  await runRowAction('a1', 'inbox-quick-mute');
  expect(setConversationAttention).toHaveBeenCalledWith({ conversation: group('a1').conversation, level: 'never' });
  expect(anna.setContactAttention).not.toHaveBeenCalled();
  await openRowMore('a2');
  expect(rowAction('inbox-quick-contact')).toBeNull();
  await runRowAction('a1', 'inbox-quick-contact');
  expect(path()).toBe('/contact/c-anna');
});
// Value: protects=review B-I3: under Unread a row the user opened is held, and Done or Mute conversation on it lets the
// hold go, so the row leaves Needs your attention; fails_when=the re-read puts the done or muted row back, drawn read,
// with an active Done button; why_new=final review
test.each(['Done', 'Mute conversation'])(
  'under Unread, %s on a row the user opened removes that row',
  async (action) => {
    resolve.mockImplementation(() => new Promise(() => undefined));
    const buckets = {
      attention: [attended('a1', waitingAttention()), attended('a2', waitingAttention())],
      'caught-up': [] as InboxConversationRow[],
      muted: [] as InboxConversationRow[],
    };
    bucketPages(buckets);
    annaContact();
    doneMarks(buckets);
    const setConversationAttention = vi.fn(async ({ conversation }: { conversation: InboxConversationRef }) => {
      const key = JSON.stringify(conversation);
      buckets.muted = buckets.attention.filter((g) => JSON.stringify(g.conversation) === key);
      buckets.attention = buckets.attention.filter((g) => JSON.stringify(g.conversation) !== key);
    });
    Object.assign(brief(), { setConversationAttention });
    await mount('/inbox/unread?mode=prioritized');
    await click('[data-testid="inbox-attention-list"] [data-inbox-record="a1"]');
    await settle();
    expect(section('attention').querySelector('[data-row-id="a1"]')).not.toBeNull();
    if (action === 'Done') await clickRowDone('a1');
    else await runRowAction('a1', 'inbox-quick-mute');
    await settle();
    expect(attentionKeys()).toEqual(['a2']);
  },
);
// ─── Fix round 1 and 2 (prioritized-attention-by-turn group 6 review) ──────────────────────────────────────────────
/** 30 waiting rows from Anna, so Needs your attention has a page 2 (a25 to a29). */
const thirtyWaiting = () => Array.from({ length: 30 }, (_, i) => attended(`a${i}`, waitingAttention()));
const attentionPage = () => section('attention').querySelector('[data-testid="page-label"]')?.getAttribute('data-page');
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const attentionKeys = () =>
  [...section('attention').querySelectorAll('[data-row-id]')].map((row) => row.getAttribute('data-row-id'));
/** Opens page 2 of Needs your attention: a25 to a29. */
async function pageTwo() {
  await mount('/inbox?mode=prioritized');
  await click('[data-testid="inbox-attention-bucket"] [data-testid="page-next"]');
  expect(attentionPage()).toBe('2');
}

test('keeps the later Prioritized page and selects the activating row while its reader loads', async () => {
  bucketPages({ attention: thirtyWaiting(), 'caught-up': [group('a25')], muted: [] });
  const readTarget = resolve.getMockImplementation()!;
  const pending: Array<() => void> = [];
  resolve.mockImplementation(
    (request: InboxTargetRequest) => new Promise((finish) => pending.push(() => void readTarget(request).then(finish))),
  );
  setBriefForTests({
    ...brief(),
    inboxNavigation: async () => ({
      choice: { kind: 'group', group: 'email' },
      filtersShown: true,
      filtersRowShown: true,
      sort: 'newest',
    }),
  });
  await mount('/inbox', true);
  await click('[data-testid="inbox-caught-up-bucket"] h2 button');
  await click('[data-testid="inbox-attention-bucket"] [data-testid="page-next"]');
  const scroller = host.querySelector<HTMLElement>('.brief-inbox__prioritized')!;
  scroller.scrollTop = 120;
  const attentionRow = (key: string) => `[data-testid="inbox-attention-bucket"] [data-inbox-record="${key}"]`;
  const selected = (key: string) => host.querySelector(attentionRow(key))?.getAttribute('aria-pressed');

  await click(attentionRow('a25'));
  expect(url()).toContain('only=email');
  expect(attentionPage()).toBe('2');
  expect(scroller.scrollTop).toBe(120);
  expect(selected('a25')).toBe('true');
  expect(section('caught-up').querySelector('[data-inbox-record="a25"]')?.getAttribute('aria-pressed')).toBe('false');
  await act(async () => pending.shift()?.());
  expect(selected('a25')).toBe('true');
  expect(section('caught-up').querySelector('[data-inbox-record="a25"]')?.getAttribute('aria-pressed')).toBe('false');

  await click(attentionRow('a26'));
  expect(selected('a25')).toBe('false');
  expect(selected('a26')).toBe('true');
  await act(async () => buttons('Destination Back').click());
  expect(attentionPage()).toBe('2');
  expect(selected('a25')).toBe('true');
  await act(async () => buttons('Destination Forward').click());
  expect(attentionPage()).toBe('2');
  expect(selected('a26')).toBe('true');
  expect(sectionToggle('caught-up').getAttribute('aria-expanded')).toBe('true');
});
// Value: protects=round 2 for the quick actions: Done and Mute on page 2 remove their rows with no reload by the user,
// keep the page, move the counts, and Done's Undo restores its row in place; fails_when=a row stays until a refresh,
// the page jumps to 1, or Undo needs a refresh; why_new=group 6 review I1, round 2
test('Done and Mute on page 2 remove their rows in place, and Undo restores the Done row', async () => {
  const buckets = {
    attention: thirtyWaiting(),
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const a26 = buckets.attention.find((g) => g.key === 'a26')!;
  // A done conversation that would wait is in no section (main's `doneHidden`).
  const setConversationDone = vi.fn(async () => {
    buckets.attention = buckets.attention.filter((g) => g.key !== 'a26');
    return { replaced: null };
  });
  const undoConversationDone = vi.fn(async () => {
    buckets.attention = [...buckets.attention.slice(0, 26), a26, ...buckets.attention.slice(26)];
    return null;
  });
  const setConversationAttention = vi.fn(async () => {
    buckets.muted = buckets.attention.filter((g) => g.key === 'a27');
    buckets.attention = buckets.attention.filter((g) => g.key !== 'a27');
  });
  Object.assign(brief(), { setConversationDone, undoConversationDone, setConversationAttention });
  await pageTwo();
  list.mockClear();
  await clickRowDone('a26');
  await settle();
  expect(attentionKeys()).toEqual(['a25', 'a27', 'a28', 'a29']);
  expect(sectionSummary('attention')).toBe('29 waiting for you · 87 messages');
  expect(sectionSummary('caught-up')).toBe('0 conversations · 0 messages');
  expect(toasts.map((toast) => [toast.message, toast.action?.label])).toEqual([['Conversation marked done', 'Undo']]);
  await runRowAction('a27', 'inbox-quick-mute');
  await settle();
  expect(attentionPage()).toBe('2');
  expect(attentionKeys()).toEqual(['a25', 'a28', 'a29']);
  expect(pageRequests('attention').every((request) => request.cursor?.startsWith('after-25'))).toBe(true);
  await act(async () => toasts[0]!.action!.run());
  await settle();
  expect(undoConversationDone).toHaveBeenLastCalledWith(a26.conversation);
  expect(setConversationDone).toHaveBeenCalledTimes(1);
  expect(attentionPage()).toBe('2');
  expect(attentionKeys()).toEqual(['a25', 'a26', 'a28', 'a29']);
});
// Value: protects=I2 and scenario "Done from the keyboard": after Done (Enter on the focused Done button) or Mute removes
// the focused row, focus moves to the next row's record button in the same section, and to the section's list when it
// is empty; fails_when=focus falls to the body; why_new=review I2, add-inbox-priorities 6.2
test('Done and Mute move focus to the next row, or to the empty section list', async () => {
  const buckets = {
    attention: [attended('a1', waitingAttention()), attended('a2', waitingAttention())],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  const setConversationAttention = vi.fn(async () => {
    buckets.attention = buckets.attention.filter((g) => g.key !== 'a2');
  });
  Object.assign(brief(), { setConversationAttention });
  await mount('/inbox?mode=prioritized');
  // A native button: Enter (and Space) on it is its click.
  const done = rowDone('a1')!;
  act(() => done.focus());
  expect(document.activeElement).toBe(done);
  await act(async () => done.click());
  await settle();
  expect(done.isConnected).toBe(false);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a2"] [data-testid="inbox-row"]'));
  await openRowMore('a2');
  const mute = rowAction('inbox-quick-mute')!;
  act(() => mute.focus());
  await act(async () => mute.click());
  await settle();
  const listNode = host.querySelector<HTMLElement>('[data-testid="inbox-attention-list"]')!;
  expect(listNode.tabIndex).toBe(-1);
  expect(document.activeElement).toBe(listNode);
  expect(host.querySelector('[data-testid="inbox-caught-up-bucket"] ol')?.getAttribute('tabindex') ?? '-1').toBe('-1');
});
// Value: protects=scenario "Done from the keyboard" at the ends of a section: Done on the last row moves the focus to
// the row now last, and Done on the only row moves it to the section's list, never to the body; fails_when=focus falls
// to the body or to a row outside the section; why_new=add-inbox-priorities 6.2 review
test('Done on the last row focuses the row now last, and Done on the only row focuses the section list', async () => {
  const buckets = {
    attention: [attended('a1', waitingAttention()), attended('a2', waitingAttention())],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  await mount('/inbox?mode=prioritized');
  expect(attentionKeys()).toEqual(['a1', 'a2']);
  const last = rowDone('a2')!;
  act(() => last.focus());
  await act(async () => last.click());
  await settle();
  expect(attentionKeys()).toEqual(['a1']);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a1"] [data-testid="inbox-row"]'));
  const only = rowDone('a1')!;
  act(() => only.focus());
  await act(async () => only.click());
  await settle();
  expect(attentionKeys()).toEqual([]);
  expect(document.activeElement).toBe(host.querySelector('[data-testid="inbox-attention-list"]'));
});

// ─── Needs your attention grouped by priority (add-inbox-priorities 6.3) ───────────────────────────────────────────
const hireToday: InboxPriorityGroup = { id: 'p-hire', text: 'Hire a platform lead', today: true };
const shipRelease: InboxPriorityGroup = { id: 'p-ship', text: 'Ship the release', today: false };
const alwaysGroup: InboxPriorityGroup = { id: 'always' };
const inGroup = (row: InboxConversationRow, priorityGroup: InboxPriorityGroup): InboxConversationRow => ({
  ...row,
  priorityGroup,
});
/** The subheaders a section draws, in order, as the row each one stands over and its text. */
const groupHeads = (bucket = 'attention') =>
  [...section(bucket).querySelectorAll('[data-testid="inbox-priority-group"]')].map((head) => [
    head.parentElement?.querySelector(':scope > [data-row-id]')?.getAttribute('data-row-id'),
    head.querySelector('h3')?.textContent,
  ]);
// Value: protects=scenario "Group order": Needs your attention draws a subheader where the group changes, the Today
// group first with "Today:", the Always group last, as headings under the section's h2 inside the rows' own items, so
// the list counts conversations only; fails_when=a subheader is missing, repeats, leaves the list valid only as extra
// items, or another section draws one; why_new=add-inbox-priorities 6.3
test('Group order: Needs your attention draws a subheader over the first row of each priority group', async () => {
  bucketPages({
    attention: [
      inGroup(attended('a1', waitingAttention()), hireToday),
      inGroup(attended('a2', waitingAttention()), hireToday),
      inGroup(attended('a3', waitingAttention()), shipRelease),
      inGroup(attended('a4', waitingAttention()), alwaysGroup),
      inGroup(attended('a5', waitingAttention()), alwaysGroup),
    ],
    'caught-up': [group('c1')],
    muted: [],
  });
  await mount('/inbox?mode=prioritized');
  expect(groupHeads()).toEqual([
    ['a1', 'Today: Hire a platform lead'],
    ['a3', 'Ship the release'],
    ['a4', 'Always'],
  ]);
  const listNode = host.querySelector('[data-testid="inbox-attention-list"]')!;
  expect([...listNode.children].map((child) => child.tagName)).toEqual(['LI', 'LI', 'LI', 'LI', 'LI']);
  expect(listNode.querySelectorAll(':scope > li > .brief-inbox__item > [data-testid="inbox-row"]')).toHaveLength(5);
  expect(section('attention').querySelector('h2')).not.toBeNull();
  expect(
    listNode.querySelector(
      '[data-testid="inbox-priority-group"] [tabindex], [data-testid="inbox-priority-group"] button',
    ),
  ).toBeNull();
  await click('[data-testid="inbox-caught-up-bucket"] h2 .brief-inbox__bucket-toggle');
  expect(groupHeads('caught-up')).toEqual([]);
  // For your information has the same item shape, with no band.
  expect(section('caught-up').querySelector('li > .brief-inbox__item > [data-testid="inbox-row"]')).not.toBeNull();
});
// Value: protects=review Important 1 and fix round 2: the band stays out of the row's positioned box. Each li holds the
// band (first row of a group only) and then one `.brief-inbox__item` box that carries `data-row-id`; the record
// button, the avatar, the Done button and the row-end actions are children of that box, so their absolute places and
// the box's hover and focus-within rules never reach the band; fails_when=the band sits inside the positioned box, a
// row part is a direct child of the li, or the li carries the positioning class; why_new=6.3 fix rounds 1 and 2
test('a grouped row keeps its parts in its own box under the subheader', async () => {
  bucketPages({
    attention: [inGroup(annaWaiting('a1'), shipRelease), inGroup(annaWaiting('a2'), shipRelease)],
    'caught-up': [],
    muted: [],
  });
  annaContact();
  await mount('/inbox?mode=prioritized');
  for (const key of ['a1', 'a2']) {
    const box = section('attention').querySelector<HTMLElement>(`[data-row-id="${key}"]`)!;
    expect(box.className).toBe('brief-inbox__item');
    const li = box.parentElement!;
    expect(li.tagName).toBe('LI');
    expect(li.className).toBe('');
    const children = [...li.children].map((child) => child.getAttribute('data-testid') ?? child.className);
    expect(children).toEqual(key === 'a1' ? ['inbox-priority-group', 'brief-inbox__item'] : ['brief-inbox__item']);
    expect(box.querySelector('[data-testid="inbox-priority-group"]')).toBeNull();
    for (const part of [
      '[data-testid="inbox-row"]',
      '.inbox-row__avatar',
      'button[data-testid="inbox-row-done"]',
      '.inbox-row__actions',
    ])
      expect(box.querySelector(`:scope > ${part}`), part).not.toBeNull();
    expect(box.querySelector('.inbox-row__done-slot')).not.toBeNull();
    expect(li.querySelector(':scope > [data-testid="inbox-row"], :scope > .inbox-row__actions')).toBeNull();
  }
});
// Value: protects="When matching is off or no priority is active, Needs your attention SHALL show no priority
// subheader": rows that carry no group draw the list as before; fails_when=a subheader shows; why_new=6.3
test('Needs your attention shows no subheader when no row carries a priority group', async () => {
  bucketPages({ attention: [attended('a1', waitingAttention()), attended('a2', waitingAttention())], muted: [] });
  await mount('/inbox?mode=prioritized');
  expect(attentionKeys()).toEqual(['a1', 'a2']);
  expect(groupHeads()).toEqual([]);
  // The same item shape as a grouped list, with no band.
  const listNode = host.querySelector('[data-testid="inbox-attention-list"]')!;
  expect(listNode.querySelectorAll(':scope > li > .brief-inbox__item > [data-testid="inbox-row"]')).toHaveLength(2);
  expect([...listNode.querySelectorAll(':scope > li')].map((li) => li.children.length)).toEqual([1, 1]);
});
// Value: protects=review fix round 2: a 'priorities' refresh that turns a list from no group to grouped keeps each
// row's elements (one item shape for every list), so the focused record button is the same node and keeps the focus;
// fails_when=the rows remount and focus drops to the body; why_new=6.3 fix round 2
test('a priorities refresh that groups the list keeps the focused row button and its focus', async () => {
  const inboxListeners = new Set<(change: unknown) => void>();
  const buckets = {
    attention: [attended('a1', waitingAttention()), attended('a2', waitingAttention())],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  let generation = 'p0';
  const read = list.getMockImplementation()!;
  list.mockImplementation(async (request: InboxConversationRequest) => ({ ...(await read(request)), generation }));
  Object.assign(brief(), {
    onInboxLocalChanged: (cb: (change: unknown) => void) => (inboxListeners.add(cb), () => inboxListeners.delete(cb)),
  });
  await mount('/inbox?mode=prioritized');
  expect(groupHeads()).toEqual([]);
  const button = host.querySelector<HTMLElement>('[data-row-id="a2"] [data-testid="inbox-row"]')!;
  act(() => button.focus());
  expect(document.activeElement).toBe(button);
  // The user adds a first active priority, and both rows match it.
  buckets.attention = buckets.attention.map((row) => inGroup(row, shipRelease));
  generation = 'p1';
  await act(async () => inboxListeners.forEach((cb) => cb({ sequence: 4, kind: 'priorities', accountIds: [] })));
  await settle();
  expect(host.querySelector('[data-testid="inbox-priority-group"]')?.textContent).toBe('Ship the release');
  expect(host.querySelector('[data-row-id="a2"] [data-testid="inbox-row"]')).toBe(button);
  expect(button.isConnected).toBe(true);
  expect(document.activeElement).toBe(button);
  expect(groupHeads()).toEqual([['a1', 'Ship the release']]);
});
// Value: protects=the seam for task 6.4: `data-row-id` is on the row's box, so the row focus lookups (usePageFocus's
// focusRow and useVisitRowAnchor's focusWithin, both "the first control in [data-row-id]") reach the record button,
// never a control in the band; fails_when=a button in the band takes the row's restored focus; why_new=6.3 fix round 2
test("a row's restored focus lands on its record button, not on a control in the subheader", async () => {
  bucketPages({
    attention: [inGroup(attended('a1', waitingAttention()), shipRelease)],
    'caught-up': [],
    muted: [],
  });
  await mount('/inbox?mode=prioritized');
  const listNode = host.querySelector<HTMLElement>('[data-testid="inbox-attention-list"]')!;
  // Task 6.4 puts an "N done" button at the band's end.
  const band = listNode.querySelector('[data-testid="inbox-priority-group"]')!;
  band.append(Object.assign(document.createElement('button'), { type: 'button', textContent: '2 done' }));
  act(() => {
    expect(focusRow(listNode, 'a1')).toBe(true);
  });
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a1"] [data-testid="inbox-row"]'));
});
// Value: protects=scenario "A page boundary inside a group": page 2 opens inside a group, names it once at its top and
// then the next group, and repeats no row; fails_when=page 2's first rows have no subheader or a group shows twice;
// why_new=add-inbox-priorities 6.3
test('A page boundary inside a group: page 2 names the continuing group once at its top', async () => {
  bucketPages({
    attention: thirtyWaiting().map((row, i) => inGroup(row, i < 27 ? shipRelease : alwaysGroup)),
    'caught-up': [],
    muted: [],
  });
  await mount('/inbox?mode=prioritized');
  expect(groupHeads()).toEqual([['a0', 'Ship the release']]);
  await click('[data-testid="inbox-attention-bucket"] [data-testid="page-next"]');
  expect(attentionPage()).toBe('2');
  expect(attentionKeys()).toEqual(['a25', 'a26', 'a27', 'a28', 'a29']);
  expect(groupHeads()).toEqual([
    ['a25', 'Ship the release'],
    ['a27', 'Always'],
  ]);
});
// Value: protects=focus after Done skips subheaders: Done on a group's only row removes its subheader on the next read
// and moves focus to the next row's record button, not to a subheader; fails_when=the empty group keeps its subheader
// or focus lands on a band or the body; why_new=add-inbox-priorities 6.3
test('Done on the last row of a group removes its subheader and focuses the next row', async () => {
  const buckets = {
    attention: [
      inGroup(attended('a1', waitingAttention()), hireToday),
      inGroup(attended('a2', waitingAttention()), shipRelease),
      inGroup(attended('a3', waitingAttention()), shipRelease),
    ],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  await mount('/inbox?mode=prioritized');
  const done = rowDone('a1')!;
  act(() => done.focus());
  await act(async () => done.click());
  await settle();
  expect(attentionKeys()).toEqual(['a2', 'a3']);
  expect(groupHeads()).toEqual([['a2', 'Ship the release']]);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a2"] [data-testid="inbox-row"]'));
});
// Value: protects=the subheader follows its group: Done on the first row of a group with more rows moves the subheader
// to the group's next row on the next read, with no second band, and focus goes to that row; fails_when=the band
// leaves with the row, shows twice, or focus falls to the body; why_new=6.3 fix round 1
test('Done on the first row of a group moves its subheader to the next row of that group', async () => {
  const buckets = {
    attention: [
      inGroup(attended('a1', waitingAttention()), shipRelease),
      inGroup(attended('a2', waitingAttention()), shipRelease),
      inGroup(attended('a3', waitingAttention()), shipRelease),
      inGroup(attended('a4', waitingAttention()), alwaysGroup),
    ],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  await mount('/inbox?mode=prioritized');
  expect(groupHeads()).toEqual([
    ['a1', 'Ship the release'],
    ['a4', 'Always'],
  ]);
  const done = rowDone('a1')!;
  act(() => done.focus());
  await act(async () => done.click());
  await settle();
  expect(attentionKeys()).toEqual(['a2', 'a3', 'a4']);
  expect(groupHeads()).toEqual([
    ['a2', 'Ship the release'],
    ['a4', 'Always'],
  ]);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a2"] [data-testid="inbox-row"]'));
});
// Value: protects=the in-place refresh on a 'priorities' change: the groups re-draw from the new read, the open
// conversation stays selected and the reader stays open; fails_when=the subheaders keep the old groups or the
// selection drops; why_new=add-inbox-priorities 6.3
test('a priorities change re-draws the groups in place and keeps the selected row', async () => {
  const inboxListeners = new Set<(change: unknown) => void>();
  const buckets = {
    attention: [
      inGroup(attended('a1', waitingAttention()), shipRelease),
      inGroup(attended('a2', waitingAttention()), alwaysGroup),
    ],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  // A priorities write moves main's generation, so the counts read asks the shown page to re-read.
  let generation = 'p0';
  const read = list.getMockImplementation()!;
  list.mockImplementation(async (request: InboxConversationRequest) => ({ ...(await read(request)), generation }));
  Object.assign(brief(), {
    onInboxLocalChanged: (cb: (change: unknown) => void) => (inboxListeners.add(cb), () => inboxListeners.delete(cb)),
  });
  await mount('/inbox?mode=prioritized');
  await click('[data-row-id="a1"] [data-inbox-record]');
  expect(url()).toContain('record=a1');
  const selectedClass = host.querySelector('[data-row-id="a1"] [data-testid="inbox-row"]')!.className;
  expect(selectedClass).toContain('record-row--selected');
  // The user sets a Today mark on Ship the release, and a2 now matches it too.
  const shipToday: InboxPriorityGroup = { ...shipRelease, today: true };
  buckets.attention = buckets.attention.map((row) => inGroup(row, shipToday));
  generation = 'p1';
  await act(async () => inboxListeners.forEach((cb) => cb({ sequence: 3, kind: 'priorities', accountIds: [] })));
  await settle();
  expect(groupHeads()).toEqual([['a1', 'Today: Ship the release']]);
  expect(url()).toContain('record=a1');
  expect(host.querySelector('[data-row-id="a1"] [data-testid="inbox-row"]')!.className).toBe(selectedClass);
});
// Value: protects=scenario "Undo" with two notices: each toast's Undo takes back the Done of its own conversation, in any
// order, and leaves the other one done; fails_when=an Undo names the latest conversation, or restores both;
// why_new=add-inbox-priorities 6.2 review
test('two Dones on two conversations: each toast Undo takes back its own conversation', async () => {
  const buckets = {
    attention: [
      attended('a1', waitingAttention()),
      attended('a2', waitingAttention()),
      attended('a3', waitingAttention()),
    ],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const { undoConversationDone } = doneMarks(buckets);
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  await clickRowDone('a2');
  expect(attentionKeys()).toEqual(['a3']);
  expect(toasts.map((toast) => toast.message)).toEqual(['Conversation marked done', 'Conversation marked done']);
  // The second notice's Undo first: only a2 returns.
  await act(async () => toasts[1]!.action!.run());
  await settle();
  expect(undoConversationDone.mock.calls).toEqual([[group('a2').conversation]]);
  expect(attentionKeys()).toEqual(['a2', 'a3']);
  // Then the first notice's Undo: a1 returns too.
  await act(async () => toasts[0]!.action!.run());
  await settle();
  expect(undoConversationDone.mock.calls).toEqual([[group('a2').conversation], [group('a1').conversation]]);
  expect(attentionKeys()).toEqual(['a1', 'a2', 'a3']);
  expect(sectionSummary('attention')).toBe('3 waiting for you · 9 messages');
});
// ─── Sender card (compact-inbox-density-and-controls 5.3) ──────────────────────────────────────────────────────────
type RowWho = NonNullable<InboxConversationRow['representative']['who']>;
const annaWho: RowWho = {
  kind: 'person',
  name: 'Anna Lindqvist',
  to: false,
  more: 0,
  contact: { id: 'c-anna', name: 'Anna Lindqvist', verified: true, avatarUri: null },
  identity: 'anna@x.com',
};
const channelWho: RowWho = {
  kind: 'group',
  name: '#tds-traveling-band',
  to: false,
  more: 0,
  contact: null,
  identity: null,
  sender: 'Patrick Scully',
};
/** A row whose representative names `who` (Anna by default), as main lists it. */
const fromWho = (row: InboxConversationRow, who: RowWho = annaWho): InboxConversationRow => ({
  ...row,
  representative: { ...row.representative, who },
});
const annaWaiting = (id: string, extra: Partial<RecordAttention> = {}) =>
  fromWho(attended(id, waitingAttention({ sender: { contactIds: ['c-anna'], name: 'Anna Lindqvist' }, ...extra })));
const senderTrigger = (key: string) =>
  host.querySelector<HTMLElement>(`[data-row-id="${key}"] [data-testid="inbox-row-sender"]`);
const senderCard = () => document.querySelector<HTMLElement>('[data-testid="inbox-sender-card"]');
const cardHead = () => senderCard()?.querySelector('[data-testid="inbox-sender-card-head"]')?.textContent;
const cardButton = (name: string) =>
  [...(senderCard()?.querySelectorAll('button') ?? [])].find((b) => b.textContent === name);
async function openCard(key: string) {
  await act(async () => senderTrigger(key)!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
const pointer = (target: Element, type: 'pointerover' | 'pointerout') =>
  act(() => {
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerType: 'mouse',
        relatedTarget: type === 'pointerout' ? document.body : null,
      }),
    );
  });

// Value: protects=the sender card replaces Why (D3, D4): no reason or "wrote last" on the row; opening the card reads
// the Contact once and shows the source header and the one setting, without selecting the row or reading a body;
// fails_when=the row names who wrote last, the card reads twice or before it opens, or opening it opens the
// conversation; why_new=compact-inbox-density-and-controls 5.3
test('opening a sender card reads the Contact once and shows its setting, and selects nothing', async () => {
  bucketPages({ attention: [annaWaiting('a1')], muted: [] });
  const anna = annaContact();
  await mount('/inbox?mode=prioritized');
  expect(text()).not.toContain('wrote last');
  expect(host.querySelector('[data-testid="inbox-row-why"]')).toBeNull();
  expect(anna.getContact).not.toHaveBeenCalled();
  await openCard('a1');
  expect(anna.getContact).toHaveBeenCalledTimes(1);
  expect(anna.getContact).toHaveBeenCalledWith('c-anna');
  expect(cardHead()).toBe('Gmail · G');
  expect(senderCard()?.textContent).toContain('Show messages from Anna Lindqvist…');
  expect(cardButton('Always')?.getAttribute('aria-pressed')).toBe('true');
  expect(senderTrigger('a1')?.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[data-row-id="a1"] [data-testid="inbox-row-more"]')).not.toBeNull();
  expect(url()).not.toContain('record=');
  expect(reader.requests).toEqual([]);
  expect(setRead).not.toHaveBeenCalled();
});

// Value: protects=Review Focus 1: a pointer that crosses many rows starts no Contact read; only an opened card reads;
// fails_when=a hover shorter than the owned delay opens a card or reads a Contact; why_new=compact-inbox-density 5.3
test('a pointer pass over five triggers reads no Contact, and a rest opens one card', async () => {
  const keys = ['a1', 'a2', 'a3', 'a4', 'a5'];
  bucketPages({ attention: keys.map((key) => annaWaiting(key)), muted: [] });
  const anna = annaContact();
  await mount('/inbox?mode=prioritized');
  for (const key of keys) {
    pointer(senderTrigger(key)!, 'pointerover');
    pointer(senderTrigger(key)!, 'pointerout');
  }
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(anna.getContact).not.toHaveBeenCalled();
  expect(senderCard()).toBeNull();
  pointer(senderTrigger('a3')!, 'pointerover');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 450)));
  expect(senderCard()).not.toBeNull();
  expect(senderTrigger('a3')?.getAttribute('aria-expanded')).toBe('true');
  expect(anna.getContact).toHaveBeenCalledTimes(1);
  expect(url()).not.toContain('record=');
});

// Value: protects=D4's Contact rule: the card offers a setting only for the one Contact whose name the trigger shows;
// fails_when=a choice could apply to a person the row does not name, or to a shared sender;
// why_new=compact-inbox-density 5.3
test('a card whose shown name is not the deciding sender, or a shared sender, shows the header only', async () => {
  const bea: RowWho = {
    ...annaWho,
    name: 'Bea',
    contact: { id: 'c-bea', name: 'Bea', verified: true, avatarUri: null },
  };
  bucketPages({
    attention: [
      fromWho(attended('a1', waitingAttention({ sender: { contactIds: ['c-anna'], name: 'Anna' } })), bea),
      annaWaiting('a2', { sender: { contactIds: ['c-anna', 'c-ann2'], name: 'Anna Lindqvist' } }),
    ],
    muted: [],
  });
  const anna = annaContact();
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  expect(cardHead()).toBe('Gmail · G');
  expect(senderCard()?.querySelector('[data-testid="inbox-sender-card-body"]')).toBeNull();
  await openCard('a2');
  expect(senderTrigger('a1')?.getAttribute('aria-expanded')).toBe('false');
  expect(senderCard()?.querySelector('[data-testid="inbox-sender-card-body"]')).toBeNull();
  expect(document.querySelectorAll('[data-testid="inbox-sender-card"]')).toHaveLength(1);
  expect(anna.getContact).not.toHaveBeenCalled();
});

// Value: protects=spec scenario "Writer on a channel row": the card opens from the writer, names the workspace and the
// channel, and applies to the writer's Contact; fails_when=the channel name opens a card or the setting misses the
// writer; why_new=compact-inbox-density 5.3
test('the card of a channel row applies to the writer and names the workspace and the channel', async () => {
  summaries.push(summary('slack', 'S', 1));
  const channel = fromWho(
    {
      ...attended('c1', waitingAttention({ sender: { contactIds: ['c-pat'], name: 'Patrick Scully' } })),
      conversation: { source: 'slack', accountId: 'S', identity: { kind: 'native', id: 'c1' } },
      representative: { ...group('c1', 'slack', 'S').representative },
    },
    channelWho,
  );
  bucketPages({ attention: [channel], muted: [] });
  const getContact = vi.fn(async (id: string) =>
    id === 'c-pat' ? { id, displayName: 'Patrick Scully', attention: favoriteAnna } : null,
  );
  const setContactAttention = vi.fn(async () => ({ contactId: 'c-pat' }));
  Object.assign(brief(), { getContact, setContactAttention });
  await mount('/inbox?mode=prioritized');
  expect(senderTrigger('c1')?.textContent).toBe('Patrick Scully');
  await openCard('c1');
  expect(cardHead()).toBe('Slack · S · #tds-traveling-band');
  expect(senderCard()?.textContent).toContain('Show messages from Patrick Scully…');
  await act(async () => cardButton('Never')!.click());
  await settle();
  expect(setContactAttention).toHaveBeenCalledWith('c-pat', 'never');
});

// Value: protects=spec scenario "A choice that keeps the row": the card stays open with the committed value and no
// notice; fails_when=the card closes or a toast claims a move; why_new=compact-inbox-density 5.3
test('a save that keeps the row keeps the card open with the new value', async () => {
  bucketPages({ attention: [annaWaiting('a1')], muted: [] });
  const anna = annaContact();
  anna.setContactAttention.mockImplementation(async () => {
    anna.state.attention = { ...favoriteAnna, level: 'priorities', explicit: true, source: { kind: 'personal' } };
    return { contactId: 'c-anna' };
  });
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  await act(async () => cardButton('By priority')!.click());
  await settle();
  expect(anna.setContactAttention).toHaveBeenCalledWith('c-anna', 'priorities');
  expect(senderCard()).not.toBeNull();
  expect(cardButton('By priority')?.getAttribute('aria-pressed')).toBe('true');
  expect(cardButton('Reset')).toBeDefined();
  expect(senderCard()?.textContent).not.toMatch(/Your choice|overrides it/);
  expect(toasts).toEqual([]);
});

// Value: protects=spec scenario "Never from the card": the row moves, the card closes, a notice names the change with
// Undo, focus moves to a usable list target (the next row), and Undo clears the override; fails_when=the card stays on a
// row that left, focus falls to the body, or Undo writes a value; why_new=compact-inbox-density 5.3
test('Never from the card moves the row, closes the card, focuses the list and offers Undo', async () => {
  const buckets = { attention: [annaWaiting('a1'), annaWaiting('a2')], muted: [] as InboxConversationRow[] };
  bucketPages(buckets);
  const anna = annaContact();
  anna.setContactAttention.mockImplementation(async (_id, level) => {
    if (level === 'never') {
      buckets.muted = buckets.attention.filter((g) => g.key === 'a1');
      buckets.attention = buckets.attention.filter((g) => g.key !== 'a1');
    } else {
      buckets.attention = [annaWaiting('a1'), ...buckets.attention];
      buckets.muted = [];
    }
    return { contactId: 'c-anna' };
  });
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  const never = cardButton('Never')!;
  act(() => never.focus());
  await act(async () => never.click());
  await settle();
  expect(anna.setContactAttention).toHaveBeenLastCalledWith('c-anna', 'never');
  expect(section('attention').querySelector('[data-row-id="a1"]')).toBeNull();
  expect(senderCard()).toBeNull();
  expect(toasts.map((toast) => [toast.message, toast.action?.label])).toEqual([
    ['Anna Lindqvist set to Never', 'Undo'],
  ]);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a2"] [data-testid="inbox-row"]'));
  await act(async () => toasts[0]!.action!.run());
  await settle();
  expect(anna.setContactAttention).toHaveBeenLastCalledWith('c-anna', null);
  expect(section('attention').querySelector('[data-row-id="a1"]')).not.toBeNull();
});

// Value: protects=spec scenario "Reset from the card": Reset saves null, the sender inherits its default again, the row
// moves to the section the inherited setting gives with a notice and Undo, and Undo restores the earlier explicit
// override; fails_when=Reset writes a value, no notice shows, or Undo clears the override instead of restoring it;
// why_new=review finding 7 (compact-inbox-density-and-controls)
test('Reset from the card saves null, moves the row with a notice, and Undo restores the override', async () => {
  const buckets = { attention: [annaWaiting('a1'), annaWaiting('a2')], muted: [] as InboxConversationRow[] };
  bucketPages(buckets);
  const override: ContactAttention = {
    level: 'always',
    explicit: true,
    source: { kind: 'personal' },
    inherited: { level: 'never', source: { kind: 'everyone' } },
  };
  const anna = annaContact(override);
  anna.setContactAttention.mockImplementation(async (_id, level) => {
    if (level === null) {
      anna.state.attention = { ...override.inherited, explicit: false, inherited: override.inherited };
      buckets.muted = buckets.attention.filter((g) => g.key === 'a1');
      buckets.attention = buckets.attention.filter((g) => g.key !== 'a1');
    } else {
      anna.state.attention = { ...override, level: level as ContactAttention['level'] };
      buckets.attention = [annaWaiting('a1'), ...buckets.attention];
      buckets.muted = [];
    }
    return { contactId: 'c-anna' };
  });
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  await act(async () => cardButton('Reset')!.click());
  await settle();
  expect(anna.setContactAttention).toHaveBeenCalledTimes(1);
  expect(anna.setContactAttention).toHaveBeenLastCalledWith('c-anna', null);
  expect(section('attention').querySelector('[data-row-id="a1"]')).toBeNull();
  expect(senderCard()).toBeNull();
  expect(toasts.map((toast) => [toast.message, toast.action?.label])).toEqual([
    ['Anna Lindqvist set to Never', 'Undo'],
  ]);
  await act(async () => toasts[0]!.action!.run());
  await settle();
  expect(anna.setContactAttention).toHaveBeenCalledTimes(2);
  expect(anna.setContactAttention).toHaveBeenLastCalledWith('c-anna', 'always');
  expect(section('attention').querySelector('[data-row-id="a1"]')).not.toBeNull();
});

// Value: protects=Review Focus 2: a re-read that removes the open card's row closes the card and leaves focus in the
// list, never on a removed node; fails_when=the card stays open for a row that is gone or focus falls to the body;
// why_new=compact-inbox-density 5.3
test('a re-read that removes the open row closes the card and keeps focus in the list', async () => {
  rows = [fromWho(group('one')), fromWho(group('two'))];
  annaContact();
  await mount('/inbox?source=gmail&mode=standard');
  const trigger = senderTrigger('one')!;
  act(() => trigger.focus());
  await act(async () =>
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })),
  );
  await settle();
  expect(senderCard()).not.toBeNull();
  rows = [fromWho(group('two'))];
  await click('[data-testid="inbox-refresh"]');
  await settle();
  await settle();
  expect(host.querySelector('[data-row-id="one"]')).toBeNull();
  expect(senderCard()).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('[data-testid="inbox-sources"]'));
});

// Value: protects=spec scenario "Late response after a move": a Contact read that answers after the view changed opens
// and fills no card; fails_when=the late answer opens a card in the new view; why_new=compact-inbox-density 5.3
test('a Contact answer that arrives after the view changed opens nothing', async () => {
  bucketPages({ attention: [annaWaiting('a1')], muted: [] });
  let answer: (value: unknown) => void = () => undefined;
  const getContact = vi.fn(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  Object.assign(brief(), { getContact, setContactAttention: vi.fn() });
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  expect(getContact).toHaveBeenCalledTimes(1);
  await act(async () => buttons('Inbox').click());
  await settle();
  expect(senderCard()).toBeNull();
  await act(async () => answer({ id: 'c-anna', displayName: 'Anna', attention: favoriteAnna }));
  await settle();
  expect(senderCard()).toBeNull();
  expect(document.querySelector('[role="group"][aria-label^="Show messages from"]')).toBeNull();
});

// Value: protects=the card outside Prioritized (D4 "Views"): a save changes the Contact's setting and re-reads the
// list, with no notice that names a section; fails_when=Standard offers no setting, skips the re-read or shows a move
// notice; why_new=compact-inbox-density 5.3
test('on Standard a save re-reads the list and shows no section notice', async () => {
  rows = [fromWho(group('one'))];
  const anna = annaContact();
  await mount('/inbox?source=gmail&mode=standard');
  await openCard('one');
  expect(cardHead()).toBe('Gmail · G');
  const before = list.mock.calls.length;
  await act(async () => cardButton('Never')!.click());
  await settle();
  expect(anna.setContactAttention).toHaveBeenCalledWith('c-anna', 'never');
  expect(list.mock.calls.length).toBeGreaterThan(before);
  expect(toasts).toEqual([]);
  expect(senderCard()).not.toBeNull();
});

// Value: protects=the user's decision that the writer after a channel's bar behaves like a mail sender, in Standard
// too (D4 "Views"); fails_when=Standard's channel card shows the header only because no attention facts name the
// writer, or a shared writer gets a setting; why_new=Standard read no Contact for a channel's writer
test("on Standard a channel row's card applies to the writer's Contact, and a shared writer gets none", async () => {
  summaries.push(summary('slack', 'S', 1));
  const pat = { id: 'c-pat', name: 'Patrick Scully', verified: true };
  const shared = { label: null, holders: [pat, { id: 'c-pat2', name: 'Patrick Scully' }] };
  rows = [
    fromWho(group('s1', 'slack', 'S'), { ...channelWho, senderContact: pat }),
    fromWho(group('s2', 'slack', 'S'), { ...channelWho, senderShared: shared }),
  ];
  const getContact = vi.fn(async (id: string) =>
    id === 'c-pat' ? { id, displayName: 'Patrick Scully', attention: favoriteAnna } : null,
  );
  const setContactAttention = vi.fn(async () => ({ contactId: 'c-pat' }));
  Object.assign(brief(), { getContact, setContactAttention });
  await mount('/inbox?mode=standard');
  expect(senderTrigger('s1')?.textContent).toBe('Patrick Scully');
  await openCard('s1');
  expect(cardHead()).toBe('Slack · S · #tds-traveling-band');
  expect(senderCard()?.textContent).toContain('Show messages from Patrick Scully…');
  await act(async () => cardButton('Never')!.click());
  await settle();
  expect(setContactAttention).toHaveBeenCalledWith('c-pat', 'never');
  const reads = getContact.mock.calls.length;
  await openCard('s2');
  expect(senderCard()?.querySelector('[data-testid="inbox-sender-card-body"]')).toBeNull();
  expect(getContact).toHaveBeenCalledTimes(reads);
});

// Value: protects=D4 "the card resolves the Contact of the name it shows" on the user's own mail: "To Anna" names one
// other person, so the card offers Anna's setting; "To Anna +2" names several, so it shows the header only;
// fails_when=a "To" row never offers a setting, or one with more recipients applies it to the first;
// why_new="To" rows were excluded outright
test('a "To" row offers the setting of the one person it names, and none when it names more', async () => {
  rows = [fromWho(group('one'), { ...annaWho, to: true }), fromWho(group('two'), { ...annaWho, to: true, more: 2 })];
  const anna = annaContact();
  await mount('/inbox?source=gmail&mode=standard');
  await openCard('one');
  expect(senderCard()?.textContent).toContain('Show messages from Anna Lindqvist…');
  await openCard('two');
  expect(senderCard()?.querySelector('[data-testid="inbox-sender-card-body"]')).toBeNull();
  expect(anna.getContact).toHaveBeenCalledTimes(1);
});

// Value: protects=D1's place in the card header: a draft names its account and where it is saved, and a channel row
// names the workspace and the channel; fails_when=the place is lost with line 3, or a Drafts & Sent card leaves out the
// account; why_new=compact-inbox-density 5.3, review finding 2
test('the card names a draft account and place, and a channel', async () => {
  summaries.push(summary('whatsapp', 'W', 0));
  Object.assign(brief(), {
    inboxDrafts: vi.fn(async () =>
      outboxPage([
        {
          id: 'draft:d1',
          kind: 'local-draft',
          source: 'whatsapp',
          accountId: 'W',
          recordId: null,
          draftId: 'd1',
          to: 'Celtics Game',
          subject: null,
          excerpt: 'See you there',
          timestamp: 3,
          conversation: null,
        },
      ]),
    ),
    inboxSent: vi.fn(async () => outboxPage([])),
    chatDraft: vi.fn(async () => null),
    getContact: vi.fn(async () => null),
  });
  await mount('/inbox/drafts');
  expect(host.querySelectorAll('[data-row-id="draft:d1"] .inbox-row__line')).toHaveLength(2);
  await openCard('draft:d1');
  expect(cardHead()).toBe('WhatsApp · W · Saved in Brief');
  expect(senderCard()?.querySelector('[data-testid="inbox-sender-card-body"]')).toBeNull();
  summaries.push(summary('slack', 'S', 1));
  rows = [fromWho(group('s1', 'slack', 'S'), channelWho)];
  await mount('/inbox?mode=standard');
  await openCard('s1');
  expect(cardHead()).toBe('Slack · S · #tds-traveling-band');
});

// Value: protects=spec "Failed save": the setting keeps the committed value with the alert, and no row moves;
// fails_when=the card shows the refused value or no alert; why_new=compact-inbox-density 5.3
test('a failed save in the card keeps the previous value and shows the alert', async () => {
  bucketPages({ attention: [annaWaiting('a1')], muted: [] });
  const anna = annaContact();
  anna.setContactAttention.mockRejectedValue(new Error('reader-unavailable'));
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  await act(async () => cardButton('Never')!.click());
  await settle();
  expect(senderCard()?.querySelector('[role="alert"]')?.textContent).toBe(
    'Could not save this rule: reader-unavailable',
  );
  expect(cardButton('Always')?.getAttribute('aria-pressed')).toBe('true');
  expect(toasts).toEqual([]);
});

// Value: protects=Mute closes the row's card and a double click is one write; fails_when=Mute writes twice or leaves the
// card open; why_new=compact-inbox-density 5.3 (was the Why panel's case)
test('Mute closes the sender card and a double click writes once', async () => {
  bucketPages({ attention: [annaWaiting('a1')], muted: [] });
  annaContact();
  const setConversationAttention = vi.fn(() => new Promise<void>(() => undefined));
  Object.assign(brief(), { setConversationAttention });
  await mount('/inbox?mode=prioritized');
  await openCard('a1');
  expect(senderCard()).not.toBeNull();
  await runRowAction('a1', 'inbox-quick-mute');
  await runRowAction('a1', 'inbox-quick-mute');
  expect(setConversationAttention).toHaveBeenCalledTimes(1);
  expect(senderCard()).toBeNull();
});

// Value: protects=a save on a later page whose cursor main refuses: the kept row keeps its card open with no notice,
// and a moved row leaves with the notice and returns in place on Undo; fails_when=the card closes on a kept row, a moved
// row stays until a refresh, or Undo needs a refresh; why_new=compact-inbox-density 5.3 (was the Why panel's case)
test('a save on page 2 keeps a kept row and its card, and removes a moved row with the notice and Undo', async () => {
  const original = thirtyWaiting().map((row) => fromWho(row));
  const buckets = { attention: original, muted: [] as InboxConversationRow[] };
  bucketPages(buckets);
  const anna = annaContact();
  anna.setContactAttention.mockImplementation(async (_id, level) => {
    if (level === 'never') {
      buckets.muted = original.filter((g) => g.key === 'a27');
      buckets.attention = original.filter((g) => g.key !== 'a27');
    } else {
      buckets.muted = [];
      buckets.attention = original;
    }
    return { contactId: 'c-anna' };
  });
  await pageTwo();
  await openCard('a27');
  await act(async () => cardButton('By priority')!.click());
  await settle();
  expect(attentionPage()).toBe('2');
  expect(attentionKeys()).toEqual(['a25', 'a26', 'a27', 'a28', 'a29']);
  expect(senderCard()).not.toBeNull();
  expect(toasts).toEqual([]);
  await act(async () => cardButton('Never')!.click());
  await settle();
  expect(attentionPage()).toBe('2');
  expect(attentionKeys()).toEqual(['a25', 'a26', 'a28', 'a29']);
  expect(senderCard()).toBeNull();
  expect(toasts.map((toast) => [toast.message, toast.action?.label])).toEqual([
    ['Anna Lindqvist set to Never', 'Undo'],
  ]);
  await act(async () => toasts[0]!.action!.run());
  await settle();
  expect(anna.setContactAttention).toHaveBeenLastCalledWith('c-anna', null);
  expect(attentionKeys()).toEqual(['a25', 'a26', 'a27', 'a28', 'a29']);
});
// Value: protects=the Prioritized head's conversation count is labelled by its bucket, so an Unread whose every unread
// conversation is muted never reads as a whole-mode total, and Muted by rule keeps its own count; fails_when=the head
// says "0 conversations" beside unread messages, or the muted bucket's count moves into the head; why_new=task-3 review 1
// ruling
test('Prioritized Unread with only muted unread conversations labels its attention count', async () => {
  bucketPages({ attention: [], muted: [group('m1', 'gmail', 'G', 'm1', 3)] });
  seedUnread([['gmail', 'G', 3]]);
  await mount('/inbox/unread?mode=prioritized');
  expect(listHead()).toBe(
    'Only unread messages in Inbox · Prioritized · All sources · 0 conversations need attention · 3 unread messages',
  );
  const muted = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Muted by rule'));
  expect(muted?.textContent).toContain('1 conversation · 3 messages');
  expect(host.querySelector('[data-testid="inbox-attention-bucket"] .brief-inbox__empty')?.textContent).toBe(
    'Nothing needs your attention for this selection.',
  );
});
// Value: protects=an empty Prioritized Unread says what an empty Standard Unread says (the scenario does not depend on
// the mode), while Prioritized All and an Unread whose only unread items are muted by rule keep the attention copy;
// fails_when=Prioritized Unread still says "Nothing needs your attention", or claims nothing is unread while Muted by
// rule holds unread conversations; why_new=task-3 review 2
test('empty Prioritized Unread explains out-of-Inbox unread', async () => {
  const UNREAD_EMPTY =
    'No unread messages in Inbox for this selection. Unread messages outside Inbox stay in their conversations.';
  const attentionEmpty = () =>
    host.querySelector('[data-testid="inbox-attention-bucket"] .brief-inbox__empty')?.textContent;
  bucketPages({ attention: [], muted: [] });
  seedUnread([['gmail', 'G', 0]]);
  await mount('/inbox/unread?mode=prioritized');
  expect(attentionEmpty()).toBe(UNREAD_EMPTY);
  await mount('/inbox?mode=prioritized');
  expect(attentionEmpty()).toBe('Nothing needs your attention for this selection.');
  bucketPages({ attention: [], muted: [group('m1')] });
  seedUnread([['gmail', 'G', 1]]);
  await mount('/inbox/unread?mode=prioritized');
  expect(attentionEmpty()).toBe('Nothing needs your attention for this selection.');
});
// Value: protects=an empty Unread says no unread Inbox messages for this selection and where the others are, never
// that the account has nothing unread (spec "Empty Unread explains where other unread messages are"); fails_when=the
// empty state claims nothing is unread or points to All; why_new=REV-34
test('empty Unread explains out-of-Inbox unread', async () => {
  rows = [group('read', 'gmail', 'G', 'read', 0)];
  seedUnread([['gmail', 'G', 0]]);
  await mount('/inbox/unread?source=gmail');
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No unread messages in Inbox for this selection. Unread messages outside Inbox stay in their conversations.',
  );
});
// Value: protects=a source with several accounts and no account chosen is read and described as all of them: one
// account being deleted hides only its own records, and the coverage names every account; fails_when=the page gates
// or describes the source by one auto-picked account; why_new=consolidate-inbox-filters 6.5 fix 3
test('a source with two accounts, one being deleted, still lists the other and describes both', async () => {
  summaries = [summary('gmail', 'G', 3), summary('gmail', 'G2', 0, 'cleanup-pending')];
  await mount('/inbox?source=gmail');
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
  expect(list).toHaveBeenLastCalledWith(expect.not.objectContaining({ accountId: expect.anything() }));
  expect(text()).toContain('G2: Deletion pending; its records are hidden.');
  await openSources();
  const card = document.querySelector('[data-testid="inbox-check-card"]')?.textContent ?? '';
  expect(card).toContain('G: 3 Inbox items · Connected · complete');
  expect(card).toContain('G2: 0 Inbox items · Connected · Deletion pending; records hidden');
});
test('a source whose every account is being deleted shows none of its records', async () => {
  summaries = [summary('gmail', 'G', 0, 'cleanup-pending'), summary('gmail', 'G2', 0, 'cleanup-pending')];
  await mount('/inbox?source=gmail');
  expect(text()).toContain('Deletion pending; records hidden.');
  expect(list).not.toHaveBeenCalled();
});
// Value: protects=a row's Mark as read on Unread reads the whole thread, keeps the row in place drawn read and does not
// open it, and a refused save restores it with Retry (inbox-filters "Inbox rows offer read actions on hover");
// fails_when=the row vanishes, opens the reader, or a failure leaves it drawn read; why_new=harmonize-inbox-view-controls 5.3
test('Mark as read on an Unread row keeps it in place drawn read; a refused save offers Retry', async () => {
  const thread = group('t1', 'gmail', 'G', 't1', 3);
  bucketPages({ attention: [thread], muted: [] });
  let reject: (error: Error) => void = () => undefined;
  const markInboxConversationRead = vi
    .fn()
    .mockImplementationOnce(async () => ({ marked: 3 }))
    .mockImplementationOnce(() => new Promise((_, r) => (reject = r)));
  Object.assign(brief(), { markInboxConversationRead });
  await mount('/inbox/unread?source=gmail&mode=standard');
  await openRowMore('t1');
  expect(rowAction('inbox-row-read')?.textContent).toContain('Mark as read');
  await runRowAction('t1', 'inbox-row-read');
  expect(markInboxConversationRead).toHaveBeenCalledWith(thread.conversation, undefined);
  expect(host.querySelector('[data-inbox-record="t1"]')?.getAttribute('data-unread')).toBeNull();
  expect(path()).toBe('/inbox/unread');
  expect(url()).not.toContain('record=');
  await openRowMore('t1');
  expect(rowAction('inbox-row-read')?.textContent).toContain('Mark as unread');
  // A second thread whose read is refused returns to unread with Retry.
  bucketPages({ attention: [thread, group('t2', 'gmail', 'G', 't2', 2)], muted: [] });
  await mount('/inbox/unread?source=gmail&mode=standard');
  await runRowAction('t2', 'inbox-row-read');
  await act(async () => reject(new Error('database is locked')));
  expect(host.querySelector('[data-inbox-record="t2"]')?.getAttribute('data-unread')).toBe('true');
  expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Retry read choice')).toBe(true);
});
// Value: protects=a double click on a row's Mark as read is one read, never read then unread (final review Important 1);
// fails_when=the second click marks the target unread while the read runs; why_new=final review
test('a second click while a row read runs does nothing', async () => {
  bucketPages({ attention: [group('t1', 'gmail', 'G', 't1', 3)], muted: [] });
  const markInboxConversationRead = vi.fn(() => new Promise(() => undefined)),
    setRecordRead = vi.fn().mockResolvedValue(undefined);
  Object.assign(brief(), { markInboxConversationRead, setRecordRead });
  await mount('/inbox/unread?source=gmail&mode=standard');
  await runRowAction('t1', 'inbox-row-read');
  await runRowAction('t1', 'inbox-row-read');
  expect(markInboxConversationRead).toHaveBeenCalledTimes(1);
  expect(setRecordRead).not.toHaveBeenCalled();
});
function seedUnread(accounts: Array<['gmail' | 'slack', string, number]>): void {
  inboxFilterCounts.accept(
    accounts.map(([source, accountId, unread]) => ({
      source,
      accountId,
      all: 10,
      unread,
      threadsWithNewReplies: 0,
      starred: 0,
      drafts: 0,
      sent: 0,
    })),
  );
}
// Value: protects=Mark all read is offered on Unread alone, in its list head, for the open choice, and only while the
// Unread count under that choice is known and above zero; fails_when=another view offers it, it starts under another
// choice, or it shows with a pending or zero count; why_new=consolidate-inbox-filters 6.9; seam=the list head's action
test('Unread offers Mark all read in its list head for the open choice while its count is known and above zero', async () => {
  const start = vi.fn(async () => ({ id: 'j', state: 'running', total: 9, processed: 0, skipped: 0, error: null }));
  Object.assign(brief(), { startInboxMarkAllRead: start, cancelInboxMarkAllRead: vi.fn() });
  const trigger = () =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-list-summary"] button')].filter(
      (b) => b.textContent === 'Mark all read',
    );
  seedUnread([['gmail', 'G', 9]]);
  await mount('/inbox/unread?source=gmail');
  expect(trigger()).toHaveLength(1);
  await act(async () => trigger()[0]!.click());
  expect(start).toHaveBeenCalledWith({ choice: expect.objectContaining({ kind: 'source', source: 'gmail' }) });
  expect(host.querySelector('[data-testid="inbox-mark-all-read"] [role="status"]')?.textContent).toBe(
    'Marking read in Brief: 0 of 9.',
  );
  for (const path of ['/inbox?source=gmail', '/inbox/starred?source=gmail', '/inbox/drafts?source=gmail']) {
    await mount(path);
    expect(trigger(), path).toHaveLength(0);
  }
  seedUnread([['gmail', 'G', 0]]);
  await mount('/inbox/unread?source=gmail');
  expect(trigger()).toHaveLength(0);
  inboxFilterCounts.clear();
  await mount('/inbox/unread?source=gmail');
  expect(trigger()).toHaveLength(0);
});
test('the source menu counts what the open view holds under each option', async () => {
  summaries.push(summary('imessage', 'M', 2));
  inboxFilterCounts.accept([
    { source: 'gmail', accountId: 'G', all: 153, unread: 7, threadsWithNewReplies: 0, starred: 2, drafts: 0, sent: 0 },
    {
      source: 'imessage',
      accountId: 'M',
      all: 20,
      unread: 4,
      threadsWithNewReplies: 0,
      starred: 1,
      drafts: 0,
      sent: 0,
    },
  ]);
  await mount('/inbox/unread');
  const items = await openSources();
  expect(
    items.map((i) => [
      i.querySelector('.inbox-sources__label')?.firstChild?.textContent,
      i.querySelector('.inbox-menu__count')?.firstChild?.textContent,
    ]),
  ).toEqual([
    ['All sources', '11'],
    ['Email only', '7'],
    ['Messaging only', '4'],
    ['Gmail', '7'],
    ['Messages', '4'],
  ]);
});
test('pending counts show no number in the source menu', async () => {
  inboxFilterCounts.clear();
  await mount('/inbox');
  const items = await openSources();
  expect(items.map((i) => i.querySelector('.inbox-menu__count')?.firstChild?.textContent)).toEqual([
    '…',
    '…',
    '…',
    '…',
  ]);
});
test('choosing Email only saves the choice and keeps the view', async () => {
  const save = vi.fn(async (n: unknown) => n);
  Object.assign(brief(), { setInboxNavigation: save });
  await mount('/inbox/unread');
  await chooseSource('Email only');
  expect(host.querySelector('[data-testid="url"]')?.textContent).toBe('only=email&mode=prioritized');
  expect(path()).toBe('/inbox/unread');
  expect(save).toHaveBeenLastCalledWith({
    choice: { kind: 'group', group: 'email' },
    filtersShown: true,
    filtersRowShown: true,
    sort: 'newest',
  });
  expect(list).toHaveBeenCalledWith(
    expect.objectContaining({ group: 'email', unread: true, limit: 25, mode: 'prioritized', bucket: 'attention' }),
  );
});
test('choosing a source keeps Prioritized on All and Unread', async () => {
  await mount('/inbox?mode=prioritized');
  await chooseSource('Gmail');
  expect(url()).toBe('source=gmail&mode=prioritized');
});
test('selecting a row under a group keeps only=… and never writes source=all', async () => {
  await mount('/inbox?only=email');
  await click('[data-inbox-record="one"]');
  const params = new URLSearchParams(host.querySelector('[data-testid="url"]')!.textContent!);
  expect([params.get('only'), params.get('source'), params.get('record')]).toEqual(['email', null, 'one']);
});
test('selecting a row under All sources writes no source', async () => {
  await mount('/inbox');
  await click('[data-inbox-record="one"]');
  const params = new URLSearchParams(url()!);
  expect([params.get('source'), params.get('record')]).toEqual([null, 'one']);
  expect(reader.requests.at(-1)?.recordId).toBe('one');
});
test('an address without a choice reads no list before the saved choice loads, then reads the saved one', async () => {
  let answer!: (state: unknown) => void;
  Object.assign(brief(), { inboxNavigation: () => new Promise((resolve) => (answer = resolve)) });
  await mount('/inbox');
  expect(list).not.toHaveBeenCalled();
  await act(async () => answer({ choice: { kind: 'group', group: 'messaging' }, filtersShown: true }));
  for (let i = 0; i < 3; i++) await act(async () => {});
  expect(url()).toBe('only=messaging');
  expect(list).toHaveBeenCalled();
  expect(list.mock.calls.every((call) => call[0].group === 'messaging')).toBe(true);
});
test('retained records remain visible and cleanup pending hides them', async () => {
  summaries = [summary('gmail', 'G', 3, 'complete', false)];
  await mount();
  expect(text()).toContain('Existing retained Inbox');
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
  summaries = [summary('gmail', 'G', 0, 'cleanup-pending', false)];
  await click('[data-testid="inbox-refresh"]');
  expect(text()).toContain('Deletion pending');
  expect(host.querySelector('[data-inbox-record="one"]')).toBeNull();
});
test('partial coverage remains available through Check Status', async () => {
  summaries = [
    { ...summary('gmail', 'G', 3, 'importing'), pendingBodies: 2, pendingAttachments: 3, failedAttachments: 1 },
  ];
  await mount();
  await openSources();
  expect(document.querySelector('[data-testid="inbox-check-card"]')?.textContent).toContain(
    '2 bodies incomplete · 3 attachments pending · 1 attachments need attention',
  );
});
test('fresh sidebar visit starts page one and a failed page read retains rows for Retry', async () => {
  rows = Array.from({ length: 26 }, (_, i) => group('g' + i));
  await mount();
  list.mockRejectedValueOnce(Error('reader offline'));
  await click('[data-testid="page-next"]');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(25);
  expect(text()).toContain('reader offline');
  await act(async () => buttons('Inbox').click());
  expect(host.querySelector('[data-testid="page-label"]')?.getAttribute('data-page')).toBe('1');
});
test('a target loaded but not displayed stays unread', async () => {
  reader.display = false;
  await mount('/inbox?source=gmail&record=one');
  expect(setRead).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
});
test('only displayed qualifying target is marked and U toggles its exact ID', async () => {
  await mount();
  await click('[data-inbox-record="one"]');
  expect(setRead).toHaveBeenCalledWith('one', true);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u' })));
  expect(setRead).toHaveBeenLastCalledWith('one', false);
});
test('reopening a previously displayed unread target waits for this opening to display', async () => {
  rows = [group('one'), group('two')];
  await mount();
  await click('[data-inbox-record="one"]');
  expect(setRead).toHaveBeenCalledWith('one', true);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u' })));
  expect(setRead).toHaveBeenLastCalledWith('one', false);
  setRead.mockClear();
  await click('[data-inbox-record="two"]');
  reader.display = false;
  // Back opens "one" without choosing it (choosing marks at once, speed-inbox-and-unread D5).
  await act(async () => buttons('Back').click());
  expect(reader.requests.at(-1)?.recordId).toBe('one');
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
  expect(setRead).not.toHaveBeenCalledWith('one', true);
});
test('a delayed heading from the previous reader opening cannot replace the current title', async () => {
  rows = [group('one'), group('two')];
  await mount();
  await click('[data-inbox-record="one"]');
  const first = reader.headings.at(-1)!;
  await click('[data-inbox-record="two"]');
  const second = reader.headings.at(-1)!;
  expect(first.request.recordId).toBe('one');
  expect(second.request.recordId).toBe('two');
  await act(async () => second.emit({ recordId: 'two', title: 'Current conversation', source: 'gmail' }));
  expect(host.querySelector('.reader-pane-title')?.textContent).toBe('Current conversation');
  await act(async () => first.emit({ recordId: 'one', title: 'Stale conversation', source: 'gmail' }));
  expect(host.querySelector('.reader-pane-title')?.textContent).toBe('Current conversation');
});
test('reopening the same record in another source rejects the old source heading', async () => {
  rows = [group('same', 'gmail', 'G'), group('same', 'imessage', 'M')];
  summaries.push(summary('imessage', 'M', 1));
  await mount();
  await click('[data-inbox-record="same"]');
  const gmail = reader.headings.at(-1)!;
  await chooseSource('Messages');
  await click('[data-inbox-record="same"]');
  const messages = reader.headings.at(-1)!;
  expect(gmail.request.scope.source).toBe('gmail');
  expect(messages.request.scope.source).toBe('imessage');
  await act(async () => messages.emit({ recordId: 'same', title: 'Messages heading', source: 'imessage' }));
  await act(async () => gmail.emit({ recordId: 'same', title: 'Old mail heading', source: 'gmail' }));
  expect(host.querySelector('.reader-pane-title')?.textContent).toBe('Messages heading');
});
test('context selection does not automatically mark read', async () => {
  await mount(
    '/inbox?source=gmail&record=newer&group=' +
      encodeURIComponent(JSON.stringify(group('one').conversation)) +
      '&context=1',
  );
  expect(reader.requests.at(-1)?.context).toBe(true);
  expect(setRead).not.toHaveBeenCalled();
});
test('All sources merges groups while filter counters keep message units and Ask draft remains available', async () => {
  rows.push(group('messages', 'imessage', 'M'));
  summaries.push(summary('imessage', 'M', 3));
  await mount('/inbox?mode=standard');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(2);
  expect(listHead()).toBeUndefined();
  expect(host.querySelector('.brief-draft')).not.toBeNull();
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ limit: 25, mode: 'standard', unread: false }));
});
test('Back restores Unread after a source change and a visit elsewhere', async () => {
  await mount('/inbox/unread');
  await chooseSource('Gmail');
  expect([path(), url()]).toEqual(['/inbox/unread', 'source=gmail&mode=prioritized']);
  await act(async () => buttons('Inbox').click());
  expect(path()).toBe('/inbox');
  await act(async () => buttons('Back').click());
  expect([path(), url()]).toEqual(['/inbox/unread', 'source=gmail&mode=prioritized']);
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'gmail', unread: true }));
});
test('Unread keeps its address through source changes', async () => {
  rows.push(group('read', 'gmail', 'G', 'read', 0));
  await mount('/inbox/unread');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(1);
  await chooseSource('Gmail');
  expect(path()).toBe('/inbox/unread');
  expect(url()).toBe('source=gmail&mode=prioritized');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(1);
  await act(async () => buttons('Inbox').click());
  expect(path()).toBe('/inbox');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(2);
});
// Value: protects=an old `?unread=1` address opens Unread with its source and selected item; an unknown view opens All;
// fails_when=the redirect drops a param, keeps `unread=1`, or an unknown view renders a page; why_new=consolidate-inbox-filters
// "Each Inbox view has its own address" (Old Unread address); seam=the page's own route wrapper
test('an old Unread address opens Unread with its source and selected item', async () => {
  await mount('/inbox?source=gmail&unread=1&record=one');
  expect(path()).toBe('/inbox/unread');
  expect(url()).toBe('source=gmail&record=one');
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ source: 'gmail', unread: true }));
  expect(list).not.toHaveBeenCalledWith(expect.objectContaining({ unread: false }));
  expect(host.querySelector('[data-testid="reader-detail"]')).not.toBeNull();
});
// Any Inbox address carrying `unread=1` opens Unread unless it names a filtered view, which drops the stray flag.
test.each([
  ['/inbox/bogus', '/inbox', ''],
  ['/inbox/all?source=gmail&record=one', '/inbox', 'source=gmail&record=one'],
  ['/inbox/all?unread=1&source=gmail', '/inbox/unread', 'source=gmail'],
  ['/inbox/bogus?unread=1', '/inbox/unread', ''],
  ['/inbox/threads?unread=1&source=gmail', '/inbox/threads', 'source=gmail'],
  ['/inbox/unread?unread=1', '/inbox/unread', ''],
  ['/inbox?unread=0&source=gmail', '/inbox', 'source=gmail'],
])('%s opens %s', async (from, to, search) => {
  await mount(from);
  expect(path()).toBe(to);
  expect(url()).toBe(search);
});
test('a sidebar filter visit focuses the list heading', async () => {
  await mount('/inbox/unread?source=gmail', { listVisit: true, focusList: true });
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  expect(document.activeElement).toBe(host.querySelector('[data-testid="inbox-list-head"] h1'));
});
test('a sidebar visit to Inbox focuses the list head even when the saved choice rewrites the address', async () => {
  Object.assign(brief(), {
    inboxNavigation: async () => ({
      choice: { kind: 'group', group: 'email' },
      filtersShown: true,
      filtersRowShown: true,
      sort: 'newest',
    }),
  });
  await mount('/inbox', { listVisit: true, focusList: true });
  for (let i = 0; i < 3; i++) await act(async () => {});
  await act(async () => new Promise((r) => setTimeout(r, 0)));
  expect(url()).toBe('only=email');
  expect(document.activeElement).toBe(host.querySelector('[data-testid="inbox-list-head"] h1'));
});
// Value: protects=both Prioritized sections are disclosures: Needs your attention starts open and can collapse, Muted
// by rule starts closed, and each header keeps its counts (inbox-attention "Attention results are scoped, bounded and
// explainable", "Collapse Needs your attention"); fails_when=Needs your attention cannot collapse, a collapsed section
// still lists rows or its pager, or a header loses its counts; why_new=harmonize-inbox-view-controls 4.1
test('Needs your attention collapses and Muted by rule expands, each header keeping its counts', async () => {
  bucketPages({ attention: [group('a1', 'gmail', 'G', 'a1', 2)], muted: [group('m1', 'gmail', 'G', 'm1', 3)] });
  await mount('/inbox?mode=prioritized');
  const toggle = (bucket: string) =>
    host.querySelector<HTMLButtonElement>(`[data-testid="inbox-${bucket}-bucket"] h2 .brief-inbox__bucket-toggle`)!;
  expect(toggle('attention').getAttribute('aria-expanded')).toBe('true');
  expect(toggle('muted').getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-testid="inbox-attention-list"]')).not.toBeNull();
  await act(async () => toggle('attention').click());
  expect(toggle('attention').getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-testid="inbox-attention-list"]')).toBeNull();
  expect(host.querySelector('[data-testid="inbox-attention-bucket"] nav')).toBeNull();
  expect(toggle('attention').textContent).toContain('Needs your attention');
  expect(toggle('attention').textContent).toMatch(/1 waiting for you · \d+ messages/);
  await act(async () => toggle('muted').click());
  expect(toggle('muted').getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('[data-testid="inbox-muted-list"] [data-inbox-record="m1"]')).not.toBeNull();
});
test('mixed buckets retain independent targets and message counts for the same native group', async () => {
  list.mockImplementation(async (req: InboxConversationRequest) => {
    const messageCount = req.bucket === 'muted' ? 2 : 5;
    return {
      rows: [
        { ...group('one', 'gmail', 'G', req.bucket === 'muted' ? 'muted-target' : 'attention-target'), messageCount },
      ],
      nextCursor: null,
      generation: 'v1',
      conversationCount: 1,
      messageCount,
    };
  });
  await mount('/inbox?mode=prioritized');
  expect(
    host.querySelector('[data-testid="inbox-muted-bucket"] .brief-inbox__bucket-toggle')?.getAttribute('aria-expanded'),
  ).toBe('false');
  await click('[data-testid="inbox-muted-bucket"] .brief-inbox__bucket-toggle');
  expect(host.querySelector('[data-testid="inbox-attention-list"] [data-inbox-record="one"]')?.textContent).toContain(
    '5 messages',
  );
  expect(host.querySelector('[data-testid="inbox-muted-list"] [data-inbox-record="one"]')?.textContent).toContain(
    '2 messages',
  );
  await click('[data-testid="inbox-muted-list"] [data-inbox-record="one"]');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'muted-target', scope: { bucket: 'muted' } });
});
test('count failures are explicit while known page metadata and held rows remain visible', async () => {
  failCounts = true;
  await mount('/inbox?mode=prioritized');
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(text()).toContain('Attention counts are unavailable');
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
  expect(text()).toContain('1 waiting for you · 3 messages');
});
test('Refresh reloads independent open buckets', async () => {
  await mount('/inbox?mode=prioritized');
  await click('[data-testid="inbox-muted-bucket"] .brief-inbox__bucket-toggle');
  list.mockClear();
  await click('[data-testid="inbox-refresh"]');
  expect(list.mock.calls.map((call) => call[0].bucket)).toContain('attention');
  expect(list.mock.calls.map((call) => call[0].bucket)).toContain('muted');
});
test('failed coverage cannot appear as an empty Inbox and Retry resumes the grouped reads', async () => {
  failCoverage = true;
  await mount('/inbox?mode=prioritized');
  expect(text()).toContain('Source coverage is unavailable');
  expect(text()).not.toContain('Nothing needs your attention');
  // All sources reads beside its coverage (speed-inbox-and-unread D4); a single source still waits for it.
  expect(list).toHaveBeenCalled();
  failCoverage = false;
  await click('.brief-inbox__coverage-wrap [role="alert"] button');
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
});

test('Standard exposes a count failure while keeping the last grouped page readable', async () => {
  failCounts = true;
  await mount('/inbox?source=gmail&mode=standard');
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(text()).toContain('Conversation counts are unavailable.');
  expect(host.querySelectorAll('[data-testid="inbox-row"]')).toHaveLength(rows.length);
});

test('coverage drops warm pages that hold an account Inbox no longer shows', async () => {
  const removed = inboxWarmKey({ mode: 'standard', unread: true }),
    kept = inboxWarmKey({ mode: 'prioritized', bucket: 'attention', unread: false });
  warmPages.set(removed, { items: [group('x', 'gmail', 'X')], nextCursor: null }, ['X']);
  warmPages.set(kept, { items: [group('g')], nextCursor: null }, ['G']);
  await mount('/inbox?source=gmail');
  expect(warmPages.get(removed)).toBeUndefined();
  expect(warmPages.get(kept)).toBeDefined();
});

/** Coverage reads that never answer: All sources must not wait for them (speed-inbox-and-unread D4). */
function coveragePending(): void {
  const never = () => new Promise<never>(() => undefined);
  setBriefForTests({
    ...navigationStubs,
    inspectionSummaries: never,
    inboxAccountCounts: never,
    listSourceSyncStatus: never,
    listInboxConversations: list,
    listPeopleFavoritesPage: favoritesPage,
    resolveInboxConversationTarget: resolve,
    setRecordRead: setRead,
    markChatConversationRead: markChat,
  });
}
test('All sources reads its conversations while coverage is still loading', async () => {
  coveragePending();
  await mount('/inbox?mode=standard');
  expect(list).toHaveBeenCalledWith(expect.objectContaining({ mode: 'standard', limit: 25 }));
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
});
test('a single source still waits for its coverage before reading', async () => {
  coveragePending();
  await mount('/inbox?source=gmail&account=A');
  expect(list).not.toHaveBeenCalled();
});

// Value: protects=choosing an Inbox row marks it read at once (the target for mail, the whole conversation for a chat) and the row and count show it before the reader answers; fails_when=InboxPage stops calling choose, a chat skips the Mark read job, a read row writes, a failed load undoes the read, Mark unread leaves the row drawn read, or Next does not mark its target; why_new=read on choosing (speed-inbox-and-unread D5) is new; seam=resolveInboxConversationTarget never answering keeps the reader's opened path out
const rowOf = (key: string) => host.querySelector(`[data-inbox-record="${key}"]`);
// The sidebar's unread number on Inbox (none when there are none) and the list head's scope line.
const sidebarUnread = () =>
  host.querySelector('a.sidebar__inbox-link .sidebar__count [aria-hidden="true"]')?.textContent;
test('choosing an unread Gmail row draws it read and marks its target before the reader answers', async () => {
  rows = [group('one', 'gmail', 'G', 'target-one')];
  seedUnread([['gmail', 'G', 1]]);
  resolve.mockImplementation(() => new Promise(() => undefined));
  setRead.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox/unread?source=gmail&mode=standard');
  expect(rowOf('one')?.getAttribute('data-unread')).toBe('true');
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Gmail · 1 conversation · 1 unread message');
  expect(sidebarUnread()).toBe('1');
  await click('[data-inbox-record="one"]');
  expect(rowOf('one')?.hasAttribute('data-unread')).toBe(false);
  // At once: neither the save nor the reader has answered.
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Gmail · 1 conversation · 0 unread messages');
  expect(sidebarUnread()).toBeUndefined();
  expect(setRead).toHaveBeenCalledTimes(1);
  expect(setRead).toHaveBeenCalledWith('target-one', true);
  expect(markChat).not.toHaveBeenCalled();
});
test('choosing an unread Slack row starts its conversation Mark read job', async () => {
  summaries = [summary('slack', 'S', 3)];
  rows = [group('C', 'slack', 'S', 't', 3)];
  seedUnread([['slack', 'S', 3]]);
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox/unread?source=slack&mode=standard');
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Slack · 1 conversation · 3 unread messages');
  await click('[data-inbox-record="C"]');
  expect(rowOf('C')?.hasAttribute('data-unread')).toBe(false);
  // The whole conversation, while its Mark read job runs.
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Slack · 1 conversation · 0 unread messages');
  expect(sidebarUnread()).toBeUndefined();
  expect(setRead).toHaveBeenCalledWith('t', true);
  expect(markChat).toHaveBeenCalledWith({ source: 'slack', accountId: 'S', nativeConversationId: 'C' });
});
test('the unread Inbox keeps a chosen chat visible while its reader is open', async () => {
  summaries = [summary('slack', 'S', 1)];
  rows = [group('C', 'slack', 'S', 't')];
  setRead.mockImplementation(async () => {
    rows = [group('C', 'slack', 'S', 't', 0)];
  });
  await mount('/inbox?source=slack&unread=1', true);
  await click('[data-inbox-record="C"]');
  expect(rowOf('C')).not.toBeNull();
  expect(rowOf('C')?.hasAttribute('data-unread')).toBe(false);
});
test('choosing a read row writes nothing', async () => {
  rows = [group('one', 'gmail', 'G', 'one', 0)];
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount();
  await click('[data-inbox-record="one"]');
  expect(setRead).not.toHaveBeenCalled();
  expect(markChat).not.toHaveBeenCalled();
});
// Value: protects=choosing a group whose target is read but whose older message is unread writes nothing and leaves the row and the Unread count as listed (a chat still reads its whole conversation); fails_when=choose assumes the target is unread whenever the group has unread messages; why_new=final review finding 3 (speed-inbox-and-unread); seam=resolveInboxConversationTarget never answering keeps the reader's opened path out
test('choosing a mail row whose target is read but an older message unread writes nothing and draws the row as listed', async () => {
  rows = [group('one', 'gmail', 'G', 'target-one', 1, false)];
  seedUnread([['gmail', 'G', 1]]);
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox/unread?source=gmail&mode=standard');
  expect(rowOf('one')?.getAttribute('data-unread')).toBe('true');
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Gmail · 1 conversation · 1 unread message');
  await click('[data-inbox-record="one"]');
  expect(rowOf('one')?.getAttribute('data-unread')).toBe('true');
  expect(listHead()).toBe('Only unread messages in Inbox · Standard · Gmail · 1 conversation · 1 unread message');
  expect(sidebarUnread()).toBe('1');
  expect(setRead).not.toHaveBeenCalled();
  expect(markChat).not.toHaveBeenCalled();
});
test('choosing a Slack row whose target is read still reads its conversation, without writing the target', async () => {
  summaries = [summary('slack', 'S', 2)];
  rows = [group('C', 'slack', 'S', 't', 2, false)];
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox?source=slack');
  await click('[data-inbox-record="C"]');
  expect(rowOf('C')?.hasAttribute('data-unread')).toBe(false);
  expect(setRead).not.toHaveBeenCalled();
  expect(markChat).toHaveBeenCalledWith({ source: 'slack', accountId: 'S', nativeConversationId: 'C' });
});
test('a chosen row stays read when its content fails to load, and the reader offers Retry', async () => {
  resolve.mockRejectedValue(Error('reader offline'));
  await mount();
  await click('[data-inbox-record="one"]');
  expect(rowOf('one')?.hasAttribute('data-unread')).toBe(false);
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('Retry');
  expect(setRead).toHaveBeenCalledTimes(1);
  expect(setRead).toHaveBeenCalledWith('one', true);
});
test('Mark unread after choosing draws the row unread again', async () => {
  await mount();
  await click('[data-inbox-record="one"]');
  expect(rowOf('one')?.hasAttribute('data-unread')).toBe(false);
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'u' })));
  expect(setRead).toHaveBeenLastCalledWith('one', false);
  expect(rowOf('one')?.getAttribute('data-unread')).toBe('true');
});
test('Next marks the target it moves to at once, and a context message is not marked', async () => {
  await mount();
  await click('[data-inbox-record="one"]');
  setRead.mockClear();
  resolve.mockImplementation(() => new Promise(() => undefined));
  await act(async () => reader.select!('next-target', false));
  expect(setRead).toHaveBeenCalledWith('next-target', true);
  await act(async () => reader.select!('context-message', true));
  expect(setRead).not.toHaveBeenCalledWith('context-message', true);
});
// Value: protects=a row chosen in one Prioritized bucket is drawn read at once whatever the same group's count is in the other bucket; fails_when=the chosen-row state and the listed counts share one key across buckets, so Muted's count keeps Attention's choice from showing; why_new=review finding r1-1 (speed-inbox-and-unread); seam=resolveInboxConversationTarget never answering keeps the reader's opened path out
test('choosing a group in Attention draws its row read whatever its Muted count is', async () => {
  summaries = [summary('slack', 'S', 3)];
  list.mockImplementation(async (req: InboxConversationRequest) => {
    const muted = req.bucket === 'muted';
    const row = group('C', 'slack', 'S', muted ? 'muted-target' : 'attention-target', muted ? 1 : 2);
    return { rows: [row], nextCursor: null, generation: 'v1', conversationCount: 1, messageCount: muted ? 1 : 2 };
  });
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox?source=slack&mode=prioritized');
  await click('[data-testid="inbox-muted-bucket"] .brief-inbox__bucket-toggle');
  const attentionRow = '[data-testid="inbox-attention-list"] [data-inbox-record="C"]',
    mutedRow = '[data-testid="inbox-muted-list"] [data-inbox-record="C"]';
  expect(host.querySelector(mutedRow)?.getAttribute('data-unread')).toBe('true');
  await click(attentionRow);
  expect(markChat).toHaveBeenCalledWith({ source: 'slack', accountId: 'S', nativeConversationId: 'C' });
  expect(host.querySelector(attentionRow)?.hasAttribute('data-unread')).toBe(false);
  // The same group's Muted row catches up on its next read.
  expect(host.querySelector(mutedRow)?.getAttribute('data-unread')).toBe('true');
});

// Value: protects=under Unread a chosen chat group stays on page 1, drawn read, while the read-state change re-reads
// the page without it, until Refresh (spec "A read chat conversation stays while its read job finishes"); fails_when=a
// change-driven re-read drops the chosen row, the held row keeps unread weight, or Refresh keeps it; why_new=BUG-004
// (fix-unread-held-row-and-approval-card D1, D2); seam=resolveInboxConversationTarget never answering keeps the reader out
test.each([
  ['Standard', '/inbox/unread?source=imessage', ''],
  ['Prioritized attention', '/inbox/unread?source=imessage&mode=prioritized', '[data-testid="inbox-attention-list"] '],
])(
  'choosing a row under Unread keeps it shown, drawn read, after the read-state change (%s)',
  async (_name, route, within) => {
    summaries = [summary('imessage', 'I', 2)];
    let generation = 'v1';
    rows = [group('A', 'imessage', 'I', 'ta', 2), group('B', 'imessage', 'I', 'tb', 1)];
    list.mockImplementation(async (request: InboxConversationRequest): Promise<InboxConversationPage> => {
      const shown = request.bucket === 'muted' ? [] : rows.filter((g) => !request.unread || g.unreadCount > 0);
      return {
        rows: shown.slice(0, request.limit),
        nextCursor: null,
        generation,
        conversationCount: shown.length,
        messageCount: shown.reduce((n, g) => n + g.unreadCount, 0),
      };
    });
    // The chosen conversation's save commits: the server no longer lists it under Unread.
    setRead.mockImplementation(async () => {
      rows = [group('A', 'imessage', 'I', 'ta', 0), group('B', 'imessage', 'I', 'tb', 1)];
      generation = 'v2';
    });
    resolve.mockImplementation(() => new Promise(() => undefined));
    await mount(route);
    const rowIn = (key: string) => host.querySelector(`${within}[data-inbox-record="${key}"]`);
    expect(rowIn('A')?.getAttribute('data-unread')).toBe('true');
    const pageReads = () =>
      list.mock.calls.filter(([request]) => request.limit === 25 && request.bucket !== 'muted').length;
    const before = pageReads();
    await click(`${within}[data-inbox-record="A"]`);
    await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
    expect(markChat).toHaveBeenCalledWith({ source: 'imessage', accountId: 'I', nativeConversationId: 'A' });
    // The change re-read page 1 without A; A stays where it was, drawn read, and B is unchanged.
    expect(pageReads()).toBeGreaterThan(before);
    expect(rowIn('A')).not.toBeNull();
    expect(rowIn('A')?.hasAttribute('data-unread')).toBe(false);
    expect(rowIn('B')?.getAttribute('data-unread')).toBe('true');
    expect(
      [...host.querySelectorAll(`${within}[data-inbox-record]`)].map((r) => r.getAttribute('data-inbox-record')),
    ).toEqual(['A', 'B']);
    expect(listHead()).toContain('1 conversation');
    await click('[data-testid="inbox-refresh"]');
    expect(rowIn('A')).toBeNull();
    expect(rowIn('B')).not.toBeNull();
  },
);

// Value: protects=a mode change is an explicit list read (inbox-membership "Refresh removes the read row"): a group held
// on Unread under Standard is gone when the user comes back from Prioritized with the reader closed; fails_when=the
// Standard list, kept mounted while Prioritized shows, brings the held row back; why_new=BUG-004 review finding 2
test('a Standard to Prioritized to Standard round-trip under Unread drops a held row', async () => {
  summaries = [summary('imessage', 'I', 2)];
  let generation = 'v1';
  rows = [group('A', 'imessage', 'I', 'ta', 2), group('B', 'imessage', 'I', 'tb', 1)];
  list.mockImplementation(async (request: InboxConversationRequest): Promise<InboxConversationPage> => {
    const shown = request.bucket === 'muted' ? [] : rows.filter((g) => !request.unread || g.unreadCount > 0);
    return {
      rows: shown.slice(0, request.limit),
      nextCursor: null,
      generation,
      conversationCount: shown.length,
      messageCount: shown.reduce((n, g) => n + g.unreadCount, 0),
    };
  });
  setRead.mockImplementation(async () => {
    rows = [group('A', 'imessage', 'I', 'ta', 0), group('B', 'imessage', 'I', 'tb', 1)];
    generation = 'v2';
  });
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox/unread?source=imessage&mode=standard', true);
  await click('[data-inbox-record="A"]');
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  expect(rowOf('A')).not.toBeNull();
  await click('[data-testid="inbox-close-reader"]');
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
  expect(rowOf('A')).not.toBeNull();
  const tab = (name: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Inbox view"] [role="tab"]')].find(
      (b) => b.textContent === name,
    )!;
  const choose = async (name: string) =>
    act(async () => {
      tab(name).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    });
  await choose('Prioritized');
  expect(url()).toContain('mode=prioritized');
  await choose('Standard');
  expect(url()).toContain('mode=standard');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(rowOf('A')).toBeNull();
  expect(rowOf('B')).not.toBeNull();
});

// Value: protects=Mark all read is an explicit list read: a group held on Unread page 1 leaves once the job's change
// re-reads the list, and the empty state shows; fails_when=a held row survives Mark all read (e2e outlook-mail and
// chat-navigation); why_new=BUG-004 e2e regression
test('Mark all read lets go of a row held on Unread, so the empty state shows', async () => {
  let generation = 'v1';
  rows = [group('A', 'gmail', 'G', 'ta', 1), group('B', 'gmail', 'G', 'tb', 1)];
  seedUnread([['gmail', 'G', 2]]);
  list.mockImplementation(async (request: InboxConversationRequest): Promise<InboxConversationPage> => {
    const shown = rows.filter((g) => !request.unread || g.unreadCount > 0);
    return {
      rows: shown.slice(0, request.limit),
      nextCursor: null,
      generation,
      conversationCount: shown.length,
      messageCount: shown.reduce((n, g) => n + g.unreadCount, 0),
    };
  });
  setRead.mockImplementation(async () => {
    rows = [group('A', 'gmail', 'G', 'ta', 0), group('B', 'gmail', 'G', 'tb', 1)];
    generation = 'v2';
  });
  const start = vi.fn(async () => {
    rows = [group('A', 'gmail', 'G', 'ta', 0), group('B', 'gmail', 'G', 'tb', 0)];
    generation = 'v3';
    return { id: 'j', state: 'running', total: 1, processed: 0, skipped: 0, error: null };
  });
  Object.assign(brief(), { startInboxMarkAllRead: start, cancelInboxMarkAllRead: vi.fn() });
  resolve.mockImplementation(() => new Promise(() => undefined));
  await mount('/inbox/unread?source=gmail', true);
  await click('[data-inbox-record="A"]');
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  expect(rowOf('A')).not.toBeNull();
  await click('[data-testid="inbox-close-reader"]');
  expect(rowOf('A')).not.toBeNull();
  const trigger = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-list-summary"] button')].find(
    (b) => b.textContent === 'Mark all read',
  )!;
  await act(async () => trigger.click());
  expect(start).toHaveBeenCalledTimes(1);
  // The job's committed change re-reads the counts and page 1.
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  expect(rowOf('A')).toBeNull();
  expect(rowOf('B')).toBeNull();
  expect(text()).toContain(
    'No unread messages in Inbox for this selection. Unread messages outside Inbox stay in their conversations.',
  );
});

const starredPage = (
  rowsOut: Array<InboxConversationRow & { origins: StarOrigin[] }>,
  unknownSources: string[] = [],
) => ({
  rows: rowsOut,
  nextCursor: null,
  generation: 'g',
  conversationCount: rowsOut.length,
  messageCount: rowsOut.length * 3,
  unknownSources,
});
test('Starred lists starred conversations in two-line rows and names unknown sources', async () => {
  const starred = vi.fn(async () => ({
    rows: [
      {
        ...group('s1', 'gmail'),
        stars: ['gmail', 'brief'] as StarOrigin[],
        starred: true,
        origins: ['gmail', 'brief'] as StarOrigin[],
      },
      {
        ...group('s2', 'slack', 'S'),
        stars: ['slack'] as StarOrigin[],
        starred: true,
        origins: ['slack'] as StarOrigin[],
      },
    ],
    nextCursor: null,
    generation: 'g',
    conversationCount: 2,
    messageCount: 6,
    unknownSources: ['whatsapp'],
  }));
  Object.assign(brief(), { inboxStarred: starred, setInboxStar: vi.fn(async () => undefined) });
  await mount('/inbox/starred');
  expect(starred).toHaveBeenCalledWith({ choice: { kind: 'all' }, limit: 25, dateBounds: expect.any(Object) });
  const shown = [...host.querySelectorAll('[data-testid="inbox-row"]')];
  expect(shown).toHaveLength(2);
  // Where the star is set is in the sender card (compact-inbox-density-and-controls D1), not on the row.
  expect(shown.map((row) => row.textContent).join('')).not.toMatch(/Starred in|Starred channel/);
  // Each row has one set star control, whatever the star's origin, and no read-only mark (unify-inbox-stars 4.1).
  expect(
    [...host.querySelectorAll('button[data-testid="inbox-row-star"]')].map((b) => b.getAttribute('aria-pressed')),
  ).toEqual(['true', 'true']);
  expect(host.querySelector('.inbox-row__actions [role="img"]')).toBeNull();
  expect(host.querySelector('[data-testid="inbox-list-summary"]')?.textContent).toContain(
    'Stars not yet known for WhatsApp.',
  );
  expect(listHead()).toBe('All sources · 2 conversations');
  expect(text()).not.toMatch(/not starred/i);
  expect(list).not.toHaveBeenCalled(); // Starred never reads the All list
});
test('Starred is empty for Messages with how-to text', async () => {
  summaries.push(summary('imessage', 'M', 2));
  Object.assign(brief(), { inboxStarred: vi.fn(async () => starredPage([])) });
  await mount('/inbox/starred?source=imessage');
  expect(text()).toContain(
    'Messages has no stars of its own. Star a conversation from its row, or a message from its toolbar.',
  );
});
test('Starred is empty elsewhere with how-to text', async () => {
  Object.assign(brief(), { inboxStarred: vi.fn(async () => starredPage([])) });
  await mount('/inbox/starred');
  expect(text()).toContain(
    'No starred conversations for this selection. Star a conversation from its row, or a message from its toolbar.',
  );
});
test('opening a Starred row reads its starred target under the Starred view', async () => {
  const row = {
    ...group('s1', 'gmail', 'G', 'starred-msg'),
    stars: ['brief'] as StarOrigin[],
    starred: true,
    origins: ['brief'] as StarOrigin[],
  };
  Object.assign(brief(), {
    inboxStarred: vi.fn(async () => starredPage([row])),
    setInboxStar: vi.fn(async () => undefined),
  });
  await mount('/inbox/starred');
  await click('[data-inbox-record="s1"]');
  expect(reader.requests.at(-1)).toMatchObject({
    recordId: 'starred-msg',
    conversation: row.conversation,
    scope: { view: 'starred' },
  });
  expect(path()).toBe('/inbox/starred');
  expect(host.querySelector('[data-inbox-record="s1"]')?.getAttribute('aria-pressed')).toBe('true');
});
const starredMessage = (id: string, timestamp: number, from: string) => ({
  item: {
    id,
    source: 'slack' as const,
    accountId: 'S',
    title: null,
    preview: `Said ${id}`,
    timestamp,
    context: 'work' as const,
    from,
  },
  state: { recordId: id, starred: true, sync: 'local' as const, failure: null, providerOrigin: null },
});
test('a starred row discloses its starred messages and each opens the reader at that record', async () => {
  const row = {
    ...group('c1', 'slack', 'S', 'latest-star'),
    origins: ['brief'] as StarOrigin[],
    starredMessageCount: 3,
    notSynced: false,
  };
  const messages = vi
    .fn()
    .mockResolvedValueOnce({
      items: [starredMessage('m3', 30, 'Ana'), starredMessage('m2', 20, 'Bo')],
      nextCursor: 'next',
    })
    .mockResolvedValueOnce({ items: [starredMessage('m1', 10, 'Cy')], nextCursor: null });
  Object.assign(brief(), {
    inboxStarred: vi.fn(async () => starredPage([row])),
    inboxStarredMessages: messages,
    setInboxStar: vi.fn(async () => undefined),
  });
  await mount('/inbox/starred');
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="inbox-starred-messages"] button[aria-expanded]')!;
  expect(toggle.textContent).toContain('3 starred messages');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(messages).not.toHaveBeenCalled(); // read on demand only
  await act(async () => toggle.click());
  expect(messages).toHaveBeenCalledWith(row.conversation);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const items = () => [...host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-starred-message"]')];
  expect(items().map((b) => b.textContent)).toEqual([expect.stringContaining('Ana'), expect.stringContaining('Bo')]);
  expect(items()[0]!.textContent).toContain('Said m3');
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-starred-messages"] button')]
      .find((b) => b.textContent === 'Show more starred messages')!
      .click(),
  );
  expect(messages).toHaveBeenLastCalledWith(row.conversation, 'next');
  expect(items()).toHaveLength(3);
  // Each is a keyboard-reachable button opening the reader at that exact record under the Starred view.
  expect(items().every((b) => b.tagName === 'BUTTON' && b.tabIndex >= 0)).toBe(true);
  await act(async () => items()[1]!.click());
  expect(reader.requests.at(-1)).toMatchObject({
    recordId: 'm2',
    conversation: row.conversation,
    scope: { view: 'starred' },
  });
  expect(new URLSearchParams(host.querySelector('[data-testid="url"]')?.textContent ?? '').get('record')).toBe('m2');
  expect(path()).toBe('/inbox/starred');
});
test('copy reads 1 starred message / N starred messages, and the rows draw no third line', async () => {
  const one = {
    ...group('c1', 'slack', 'S'),
    origins: ['brief'] as StarOrigin[],
    starredMessageCount: 1,
    notSynced: false,
  };
  const two = {
    ...group('c2', 'gmail', 'G'),
    origins: ['brief'] as StarOrigin[],
    starredMessageCount: 2,
    notSynced: true,
  };
  const none = {
    ...group('c3', 'gmail', 'G'),
    origins: ['brief'] as StarOrigin[],
    starredMessageCount: 0,
    notSynced: false,
  };
  Object.assign(brief(), {
    inboxStarred: vi.fn(async () => starredPage([one, two, none])),
    inboxStarredMessages: vi.fn(),
  });
  await mount('/inbox/starred');
  const disclosures = [...host.querySelectorAll('[data-testid="inbox-starred-messages"] button[aria-expanded]')];
  expect(disclosures.map((b) => b.textContent)).toEqual([
    expect.stringContaining('1 starred message'),
    expect.stringContaining('2 starred messages'),
  ]);
  expect(disclosures[0]!.textContent).not.toContain('1 starred messages');
  const shown = [...host.querySelectorAll('[data-testid="inbox-row"]')];
  expect(shown.every((row) => row.querySelectorAll('.inbox-row__line').length === 2)).toBe(true);
  expect(host.querySelector('.inbox-row__meta')).toBeNull();
});
test('the Starred list re-reads page 1 on a Brief star and on a Chat favorite', async () => {
  // Every subscriber hears each change (the choice provider and the counts listen too).
  const inboxListeners = new Set<(change: unknown) => void>(),
    chatListeners = new Set<(change: unknown) => void>();
  const inboxLocal = (change: unknown) => inboxListeners.forEach((cb) => cb(change)),
    chatLocal = (change: unknown) => chatListeners.forEach((cb) => cb(change));
  const starred = vi.fn(async () => starredPage([]));
  const backgroundStarred = vi.fn(async () => starredPage([]));
  Object.assign(brief(), {
    inboxStarred: starred,
    onInboxLocalChanged: (cb: (change: unknown) => void) => (inboxListeners.add(cb), () => inboxListeners.delete(cb)),
    onChatLocalChanged: (cb: (change: unknown) => void) => (chatListeners.add(cb), () => chatListeners.delete(cb)),
  });
  setBriefForTests({ ...brief(), backgroundReads: { ...brief('background'), inboxStarred: backgroundStarred } });
  await mount('/inbox/starred');
  expect(starred).toHaveBeenCalledTimes(1);
  await act(async () => inboxLocal({ sequence: 9, kind: 'stars', accountIds: ['G'] }));
  expect(backgroundStarred).toHaveBeenCalledTimes(1);
  await act(async () => chatLocal({ sequence: 9, kind: 'favorites', accountIds: ['G'] }));
  expect(backgroundStarred).toHaveBeenCalledTimes(2);
  await act(async () => chatLocal({ sequence: 10, kind: 'navigation', accountIds: [] }));
  expect(backgroundStarred).toHaveBeenCalledTimes(2);
  expect(starred).toHaveBeenCalledTimes(1);
});
test('All rows carry one star control: set for a source star, unset otherwise', async () => {
  rows = [{ ...group('one'), stars: ['gmail'], starred: true }, group('two')];
  const setInboxStar = vi.fn(async () => undefined);
  Object.assign(brief(), { setInboxStar });
  await mount();
  const item = (id: string) => host.querySelector(`[data-row-id="${id}"]`)!;
  expect(item('one').querySelector('.inbox-row__actions [role="img"]')).toBeNull();
  const one = item('one').querySelector<HTMLButtonElement>('button[data-testid="inbox-row-star"]')!;
  expect([one.getAttribute('aria-label'), one.getAttribute('aria-pressed')]).toEqual(['Remove star', 'true']);
  await openRowMore('one');
  expect(rowAction('inbox-row-star')).toBeNull();
  expect(item('two').querySelector('button[data-testid="inbox-row-star"]')?.getAttribute('aria-label')).toBe('Star');
  await clickRowStar('two');
  expect(setInboxStar).toHaveBeenCalledWith({ conversation: rows[1]!.conversation, starred: true });
  await clickRowStar('one');
  expect(setInboxStar).toHaveBeenCalledWith({ conversation: rows[0]!.conversation, starred: false });
  // Starring never opens the row.
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
});
// Value: protects=a mail reader's header shows no conversation star, so the selected message's star is its one star
// (unify-inbox-reader-headers D3; inbox-filters "One star in a mail reader"); fails_when=the conversation star comes
// back beside the message star; why_new=Inbox drew the conversation star in every reader.
test('a mail reader bar draws no conversation star; its row keeps one', async () => {
  rows = [{ ...group('one'), stars: ['gmail'], starred: true }];
  await mount();
  await click('[data-inbox-record="one"]');
  const bar = host.querySelector('[data-testid="inbox-reader-bar"]')!;
  expect(bar.querySelector('[data-testid="inbox-reader-star"]')).toBeNull();
  expect(host.querySelector('[data-row-id="one"] [data-testid="inbox-row-star"]')).not.toBeNull();
});
// A chat conversation: a mail reader shows the selected message's star, not this one (unify-inbox-reader-headers D3).
test('the reader bar draws a source star as its one set control, and S removes it', async () => {
  rows = [{ ...group('one', 'slack', 'S'), stars: ['slack'], starred: true }];
  resolve.mockImplementation(async (request: InboxTargetRequest) => ({
    scope: request.scope,
    recordId: request.recordId,
    conversation: request.conversation!,
    key: 'one',
    qualifying: true,
    latestId: 'one',
    previousId: null,
    nextId: null,
    messageCount: 3,
    stars: ['slack'],
    starred: true,
  }));
  const setInboxStar = vi.fn(async () => undefined);
  Object.assign(brief(), { setInboxStar });
  await mount('/inbox/unread?source=slack');
  await click('[data-inbox-record="one"]');
  const bar = host.querySelector('[data-testid="inbox-reader-bar"]')!;
  expect(bar.querySelector('.inbox-star-wrap [role="img"]')).toBeNull();
  const star = bar.querySelector<HTMLButtonElement>('[data-testid="inbox-reader-star"]')!;
  expect([
    star.getAttribute('aria-label'),
    star.getAttribute('aria-pressed'),
    star.getAttribute('aria-keyshortcuts'),
  ]).toEqual(['Remove star', 'true', 'S']);
  // The star is on the first line, before the pane controls (inbox-conversations "The reader header has one layout
  // for every source").
  expect(star.closest('.reader-pane-source-line')).not.toBeNull();
  const actions = [...bar.querySelectorAll('button')];
  expect(actions.indexOf(star)).toBeLessThan(actions.indexOf(bar.querySelector('[data-testid="inbox-close-reader"]')!));
  await act(async () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 's', bubbles: true })));
  expect(setInboxStar).toHaveBeenCalledWith({ conversation: rows[0]!.conversation, starred: false });
  expect(star.getAttribute('aria-label')).toBe('Star');
});
test('re-rendering Starred with unchanged rows keeps an open intro card and reads its Contact once', async () => {
  const row = {
    ...group('s1', 'gmail'),
    representative: {
      ...group('s1', 'gmail').representative,
      who: {
        kind: 'person' as const,
        name: 'Ana Costa',
        to: false,
        more: 0,
        contact: { id: 'c-ana', name: 'Ana Costa', verified: true, avatarUri: null },
        identity: 'ana@x.com',
      },
    },
    stars: ['brief'] as StarOrigin[],
    starred: true,
    origins: ['brief'] as StarOrigin[],
  };
  const getContact = vi.fn(async () => null);
  Object.assign(brief(), { inboxStarred: vi.fn(async () => starredPage([row])), getContact });
  await mount('/inbox/starred');
  await act(async () => host.querySelector<HTMLAnchorElement>('a.inbox-row__avatar')!.focus());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(getContact).toHaveBeenCalledTimes(1);
  // A count refresh re-renders the page; the rows are the same.
  await act(async () =>
    inboxFilterCounts.accept([
      {
        source: 'gmail',
        accountId: 'G',
        all: 154,
        unread: 8,
        threadsWithNewReplies: 0,
        starred: 3,
        drafts: 0,
        sent: 0,
      },
    ]),
  );
  await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(getContact).toHaveBeenCalledTimes(1);
});
test('Starred re-reads on a Chat favorite or a settled read job, never on a draft or follow', async () => {
  const chatListeners = new Set<(change: unknown) => void>();
  const chatLocal = (change: unknown) => chatListeners.forEach((cb) => cb(change));
  const starred = vi.fn(async () => starredPage([]));
  Object.assign(brief(), {
    inboxStarred: starred,
    onChatLocalChanged: (cb: (change: unknown) => void) => (chatListeners.add(cb), () => chatListeners.delete(cb)),
  });
  await mount('/inbox/starred');
  starred.mockClear();
  await act(async () => chatLocal({ sequence: 1, kind: 'drafts', accountIds: ['G'] }));
  await act(async () => chatLocal({ sequence: 2, kind: 'follow', accountIds: ['G'] }));
  const job = { id: 'j', total: 2, processed: 1, skipped: 0, error: null };
  await act(async () =>
    chatLocal({ sequence: 3, kind: 'read', accountIds: ['G'], readJob: { ...job, state: 'running' } }),
  );
  expect(starred).not.toHaveBeenCalled();
  await act(async () =>
    chatLocal({ sequence: 4, kind: 'read', accountIds: ['G'], readJob: { ...job, state: 'done' } }),
  );
  expect(starred).toHaveBeenCalledTimes(1);
  await act(async () => chatLocal({ sequence: 5, kind: 'favorites', accountIds: ['G'] }));
  expect(starred).toHaveBeenCalledTimes(2);
});
test('the reader keeps a star placed from the row after the row leaves the list', async () => {
  rows = [group('one', 'slack', 'S')];
  const inboxListeners = new Set<(change: unknown) => void>();
  const inboxLocal = (change: unknown) => inboxListeners.forEach((cb) => cb(change));
  let stored: StarOrigin[] = [];
  resolve.mockImplementation(async (request: InboxTargetRequest) => ({
    scope: request.scope,
    recordId: request.recordId,
    conversation: request.conversation ?? rows[0]!.conversation,
    key: 'one',
    qualifying: true,
    latestId: 'one',
    previousId: null,
    nextId: null,
    messageCount: 3,
    stars: stored,
    starred: stored.includes('brief'),
  }));
  const setInboxStar = vi.fn(async () => {
    stored = ['brief'];
  });
  Object.assign(brief(), {
    setInboxStar,
    onInboxLocalChanged: (cb: (change: unknown) => void) => (inboxListeners.add(cb), () => inboxListeners.delete(cb)),
  });
  await mount('/inbox/unread?source=slack');
  await click('[data-inbox-record="one"]');
  const readerStar = () =>
    host
      .querySelector('[data-testid="inbox-reader-bar"] [data-testid="inbox-reader-star"]')
      ?.getAttribute('aria-label');
  expect(readerStar()).toBe('Star');
  await clickRowStar('one');
  expect(setInboxStar).toHaveBeenCalledWith({ conversation: rows[0]!.conversation, starred: true });
  // The conversation is read now, so Unread no longer lists it; the stored star is a Brief star.
  rows = [];
  Object.assign(brief(), {
    listInboxConversations: vi.fn(async () => ({
      rows: [],
      nextCursor: null,
      generation: 'v2',
      conversationCount: 0,
      messageCount: 0,
    })),
  });
  await act(async () => inboxLocal({ sequence: 5, kind: 'stars', accountIds: ['S'] }));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  // A re-read the user did not ask for keeps the chosen group on Unread page 1; Refresh lets it leave.
  expect(host.querySelector('[data-row-id="one"]')).not.toBeNull();
  await click('[data-testid="inbox-refresh"]');
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(host.querySelector('[data-row-id="one"]')).toBeNull();
  expect(readerStar()).toBe('Remove star');
});
const outboxPage = (rows: unknown[]) => ({ rows, total: rows.length, next: null });
test('Drafts and Sent have their own tabs, addresses and counts; opening marks nothing read', async () => {
  Object.assign(brief(), {
    inboxDrafts: vi.fn(async () =>
      outboxPage([
        {
          id: 'draft:d1',
          kind: 'local-draft',
          source: 'slack',
          accountId: 'S',
          recordId: null,
          draftId: 'd1',
          to: '#general',
          subject: null,
          excerpt: 'Hi',
          timestamp: 3,
          conversation: null,
        },
      ]),
    ),
    inboxSent: vi.fn(async () => outboxPage([])),
    chatDraft: vi.fn(async () => null),
  });
  inboxFilterCounts.accept([
    { source: 'slack', accountId: 'S', all: 0, unread: 0, threadsWithNewReplies: 0, starred: 0, drafts: 1, sent: 4 },
  ]);
  await mount('/inbox/drafts');
  expect(host.querySelector('[data-testid="outbox-tab-drafts"]')?.textContent).toBe('Drafts 1');
  expect(host.querySelector('[data-testid="outbox-tab-sent"]')?.textContent).toBe('Sent 4');
  expect(host.querySelector('[data-testid="outbox-tab-drafts"]')?.getAttribute('aria-selected')).toBe('true');
  // Drafts & Sent has one order: no Prioritized / Standard switch, and no grouped list read.
  expect(text()).not.toContain('Prioritized');
  expect(list).not.toHaveBeenCalled();
  await click('[data-testid="inbox-row"]');
  expect(url()).toContain('draft=d1');
  // The local draft opens in its editable composer in the reader pane.
  expect(brief().chatDraft).toHaveBeenCalledWith('d1');
  expect(host.querySelector('[data-testid="inbox-local-draft"]')).not.toBeNull();
  expect(setRead).not.toHaveBeenCalled();
  expect(markChat).not.toHaveBeenCalled();
  await click('[data-testid="inbox-close-reader"]');
  expect(url()).not.toContain('draft=');
  await click('[data-testid="outbox-tab-sent"]');
  expect(path()).toBe('/inbox/sent');
  expect(brief().inboxSent).toHaveBeenCalledWith({ choice: { kind: 'all' }, limit: 25 });
  expect(text()).toContain('No sent messages held in Brief for this selection.');
});
const mailDraft = (source: 'gmail' | 'apple-mail' | 'outlook-mail', accountId: string) => ({
  id: 'record:g1',
  kind: 'mail-draft',
  source,
  accountId,
  recordId: 'g1',
  draftId: null,
  to: 'ana@example.com',
  subject: 'Plan',
  excerpt: 'x',
  timestamp: 3,
  conversation: { source, accountId, identity: { kind: 'native', id: 't1' } },
});
// Value: protects=inbox-filters "Drafts & Sent" (amended by add-gmail-compose): a Gmail draft offers Edit draft, which
// opens the Inbox composer on that draft's record; fails_when=the read-only note stays, the button is missing, or it
// opens another address; why_new=task 6.5
test('a Gmail draft opens in the reader with Edit draft, which opens the composer on that draft', async () => {
  Object.assign(brief(), {
    inboxDrafts: vi.fn(async () => outboxPage([mailDraft('gmail', 'G')])),
    inboxSent: vi.fn(async () => outboxPage([])),
    // The composer pane's own reads (its tests: InboxPage.compose.test.ts); held open here.
    composeAccounts: vi.fn(() => new Promise(() => {})),
    inspectContent: vi.fn(() => new Promise(() => {})),
  });
  await mount('/inbox/drafts', true);
  await click('[data-testid="inbox-row"]');
  expect(reader.requests.at(-1)).toMatchObject({
    recordId: 'g1',
    scope: { view: 'drafts' },
    conversation: { source: 'gmail', accountId: 'G', identity: { kind: 'native', id: 't1' } },
  });
  // The reader is still the mail reader (MailDetail keeps Open in Gmail); only the read-only note is gone.
  expect(host.querySelector('[data-testid="reader-detail"]')).not.toBeNull();
  expect(text()).not.toContain('This draft is edited in Gmail.');
  expect(host.querySelector('[data-testid="inbox-mail-draft-note"]')).toBeNull();
  const edit = host.querySelector<HTMLButtonElement>('[data-testid="inbox-edit-draft"]')!;
  expect(edit.textContent).toBe('Edit draft');
  // The reader's Primary action: no variant class (Open in Gmail and Reply stay Secondary).
  expect(edit.className).not.toMatch(/--secondary|--ghost/);
  // The reader displayed it (a qualifying target), yet nothing is marked read and no read toggle is offered.
  expect(setRead).not.toHaveBeenCalled();
  expect(host.querySelector('[data-testid="inbox-toggle-read"]')).toBeNull();
  // Another message of the draft's thread is not that draft: no Edit draft on it, and none for the draft's note.
  await act(async () => reader.select!('g0', true));
  expect(url()).toContain('record=g0');
  expect(host.querySelector('[data-testid="inbox-edit-draft"]')).toBeNull();
  expect(host.querySelector('[data-testid="inbox-mail-draft-note"]')).toBeNull();
  await act(async () => reader.select!('g1', false));
  await click('[data-testid="inbox-edit-draft"]');
  expect(path()).toBe('/inbox/compose');
  expect(url()).toBe('draft=g1');
  // A drilldown: Back returns to the Drafts reader visit (labelled by its record) the draft was opened from.
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('Selected');
});
test.each([
  ['apple-mail', 'A'],
  ['outlook-mail', 'O'],
] as const)('a %s draft offers the shared Edit draft action from the held reader', async (source, accountId) => {
  summaries = [summary(source, accountId, 3)];
  Object.assign(brief(), {
    inboxDrafts: vi.fn(async () => outboxPage([mailDraft(source, accountId)])),
    inboxSent: vi.fn(async () => outboxPage([])),
    composeAccounts: vi.fn(() => new Promise(() => {})),
    inspectContent: vi.fn(() => new Promise(() => {})),
  });
  await mount('/inbox/drafts');
  await click('[data-testid="inbox-row"]');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'g1', scope: { view: 'drafts' } });
  expect(host.querySelector('[data-testid="inbox-mail-draft-note"]')).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('[data-testid="inbox-edit-draft"]')?.textContent).toBe('Edit draft');
  expect(setRead).not.toHaveBeenCalled();
  await click('[data-testid="inbox-edit-draft"]');
  expect(path()).toBe('/inbox/compose');
  expect(url()).toBe('draft=g1');
});
test('a Sent row opens its conversation under Sent; display and Previous/Next mark nothing read', async () => {
  Object.assign(brief(), {
    inboxDrafts: vi.fn(async () => outboxPage([])),
    inboxSent: vi.fn(async () =>
      outboxPage([
        {
          id: 'record:s1',
          kind: 'sent',
          source: 'whatsapp',
          accountId: 'W',
          recordId: 's1',
          draftId: null,
          to: 'Ana Lopez',
          subject: null,
          excerpt: 'On my way',
          timestamp: 3,
          conversation: { source: 'whatsapp', accountId: 'W', identity: { kind: 'native', id: 'w1' } },
        },
      ]),
    ),
  });
  await mount('/inbox/sent');
  expect(host.querySelector('[data-testid="outbox-tab-sent"]')?.getAttribute('aria-selected')).toBe('true');
  await click('[data-testid="inbox-row"]');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 's1', scope: { view: 'sent' } });
  expect(url()).toContain('record=s1');
  expect(host.querySelector('[data-inbox-record="record:s1"]')?.getAttribute('aria-pressed')).toBe('true');
  await act(async () => reader.select!('s0', false));
  expect(url()).toContain('record=s0');
  expect(setRead).not.toHaveBeenCalled();
  expect(markChat).not.toHaveBeenCalled();
  expect(text()).not.toContain('This draft is edited');
});
test('Drafts re-reads when a local draft changes, never on a Chat favorite', async () => {
  const chatListeners = new Set<(change: unknown) => void>();
  const chatLocal = (change: unknown) => chatListeners.forEach((cb) => cb(change));
  const drafts = vi.fn(async () => outboxPage([]));
  Object.assign(brief(), {
    inboxDrafts: drafts,
    onChatLocalChanged: (cb: (change: unknown) => void) => (chatListeners.add(cb), () => chatListeners.delete(cb)),
  });
  await mount('/inbox/drafts');
  drafts.mockClear();
  await act(async () => chatLocal({ sequence: 1, kind: 'favorites', accountIds: ['S'] }));
  expect(drafts).not.toHaveBeenCalled();
  await act(async () => chatLocal({ sequence: 2, kind: 'drafts', accountIds: ['S'] }));
  expect(drafts).toHaveBeenCalledTimes(1);
});

// ---- People (harmonize-inbox-view-controls 8.4) ----
const anna = { id: 'c-anna', displayName: 'Anna Lindqvist', avatarUri: null, lastInteractionAt: null, contentCount: 3 };
/** Contacts by id, as getContact answers them (a merged-away id answers its survivor). */
let contacts: Map<string, { id: string; displayName: string }>;
let contactListeners: Array<(change: { accountId: string; sequence: number }) => void>;
function withPeople(): void {
  rows = [group('anna-thread'), group('other')];
  contactKeys = new Set(['anna-thread']);
  contacts = new Map([['c-anna', { id: 'c-anna', displayName: 'Anna Lindqvist' }]]);
  contactListeners = [];
  Object.assign(brief(), {
    getContact: vi.fn(async (id: string) => contacts.get(id) ?? null),
    listContactsPage: vi.fn(async () => ({ items: [anna], nextCursor: null })),
    onSourceDataChanged: (listener: (change: { accountId: string; sequence: number }) => void) => {
      contactListeners.push(listener);
      return () => void (contactListeners = contactListeners.filter((l) => l !== listener));
    },
  });
}
const listed = () => [...host.querySelectorAll('[data-inbox-record]')].map((r) => r.getAttribute('data-inbox-record'));
/** The Filters icon button's name: "Filters", or "Filters, N active" while N filters narrow the list. */
const filtersLabel = () => host.querySelector('[data-testid="inbox-filters-toggle"]')?.getAttribute('aria-label');
const markAllRead = () =>
  [...host.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-list-summary"] button')].find(
    (b) => b.textContent === 'Mark all read',
  ) ?? null;
const peopleNotice = () => host.querySelector('[data-testid="inbox-people-notice"]')?.textContent ?? null;
const wait = (ms: number) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
async function choosePerson(name: string) {
  await click('[data-testid="inbox-people"]');
  await wait(260);
  const option = [...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-people-option"]')].find(
    (b) => b.querySelector('.inbox-people__name')?.textContent === name,
  )!;
  await act(async () => option.click());
}

// Value: protects=the People filter reads the list for the Contact in the address, under the source choice, and names
// her on its trigger and in the list head with the filtered counts, while the sidebar keeps its counts (spec "Anna's
// conversations by email only"); fails_when=the read omits contactId, the head shows the sidebar's message count or
// leaves the Contact out, or the Filters button does not count her; why_new=harmonize-inbox-view-controls 8.4
test("People lists the chosen Contact's conversations and names her in the list head", async () => {
  withPeople();
  await mount('/inbox?only=email&contact=c-anna&mode=standard');
  expect(requests().at(-1)).toMatchObject({ group: 'email', contactId: 'c-anna', mode: 'standard' });
  expect(listed()).toEqual(['anna-thread']);
  expect(listHead()).toBeUndefined();
  expect(host.querySelector('[data-testid="inbox-people"]')?.textContent).toContain('Anna Lindqvist');
  expect(filtersLabel()).toBe('Filters, 2 active');
  // The sidebar keeps its counts, and its Inbox link carries the Contact (D10).
  const inboxLink = host.querySelector('a.sidebar__inbox-link');
  expect(inboxLink?.getAttribute('href')).toBe('/inbox?contact=c-anna');
  expect(inboxLink?.querySelector('.sidebar__count [aria-hidden="true"]')?.textContent).toBe('7');
  // The reader opens a listed row as without the filter; the address keeps the Contact.
  await click('[data-inbox-record="anna-thread"]');
  expect(url()).toContain('contact=c-anna');
  expect(reader.requests.at(-1)?.scope).not.toHaveProperty('contactId');
});

// Value: protects=choosing a Contact in the picker puts it in the address and reads under it, and a later source choice
// keeps it; Clear filters clears both; fails_when=the choice is saved elsewhere, lost on a source change, or kept by Clear
// filters; why_new=harmonize-inbox-view-controls 8.4
test('choosing a Contact keeps contact=<id> in the address, across source choices, until Clear filters', async () => {
  withPeople();
  await mount('/inbox?source=gmail');
  expect(listed()).toEqual(['anna-thread', 'other']);
  await choosePerson('Anna Lindqvist');
  expect(new URLSearchParams(url()).get('contact')).toBe('c-anna');
  expect(requests().at(-1)).toMatchObject({ source: 'gmail', contactId: 'c-anna' });
  expect(listed()).toEqual(['anna-thread']);
  await chooseSource('All sources');
  expect(new URLSearchParams(url()).get('contact')).toBe('c-anna');
  expect(requests().at(-1)).toMatchObject({ contactId: 'c-anna' });
  await chooseSort('Oldest');
  expect(requests().at(-1)).toMatchObject({ contactId: 'c-anna', sort: 'oldest' });
  await act(async () => buttons('Clear filters').click());
  expect(new URLSearchParams(url()).get('contact')).toBeNull();
  expect(requests().at(-1)).not.toHaveProperty('contactId');
  expect(requests().at(-1)).toMatchObject({ sort: 'oldest' });
  expect(listed()).toEqual(['other', 'anna-thread']);
});

// Value: protects=Unread withholds Mark all read while a Contact is chosen and offers it again once People is cleared
// (spec "Mark all read is withheld"); fails_when=Mark all read shows under the People filter, or does not return;
// why_new=harmonize-inbox-view-controls 8.4 (D9)
test('Mark all read is withheld while a Contact is chosen', async () => {
  withPeople();
  seedUnread([['gmail', 'G', 9]]);
  await mount('/inbox/unread?contact=c-anna');
  expect(requests().at(-1)).toMatchObject({ unread: true, contactId: 'c-anna' });
  expect(markAllRead()).toBeNull();
  await choosePerson('Everyone');
  expect(new URLSearchParams(url()).get('contact')).toBeNull();
  expect(path()).toBe('/inbox/unread');
  expect(markAllRead()).not.toBeNull();
});

// Value: protects=a Contact deleted or merged while chosen clears the filter, returns the list to the source choice and
// says so (spec "Contact deleted while chosen"); fails_when=the list stays filtered by a Contact that is gone, or clears
// silently; why_new=harmonize-inbox-view-controls 8.4
test('a Contact deleted while chosen clears the filter with a notice', async () => {
  withPeople();
  await mount('/inbox?contact=c-anna');
  expect(listed()).toEqual(['anna-thread']);
  expect(peopleNotice()).toBeNull();
  contacts.delete('c-anna');
  await act(async () => contactListeners.forEach((listener) => listener({ accountId: 'contacts', sequence: 2 })));
  await wait(1);
  expect(new URLSearchParams(url()).get('contact')).toBeNull();
  expect(peopleNotice()).toBe('The chosen Contact is no longer available. The People filter is cleared.');
  expect(requests().at(-1)).not.toHaveProperty('contactId');
  expect(listed()).toEqual(['anna-thread', 'other']);
  expect(filtersLabel()).toBe('Filters');
  // Choosing a Contact again removes the notice.
  contacts.set('c-anna', { id: 'c-anna', displayName: 'Anna Lindqvist' });
  await choosePerson('Anna Lindqvist');
  expect(peopleNotice()).toBeNull();
});

// Value: protects=an address naming a deleted or merged Contact (reached by Back or reload) clears the filter with the
// notice instead of listing nothing (Review Focus); fails_when=the gone id stays in the address or lists an empty page;
// why_new=harmonize-inbox-view-controls 8.4
test('an address naming a deleted or merged Contact clears the filter with the notice', async () => {
  withPeople();
  await mount('/inbox?contact=c-gone', true);
  await wait(1);
  expect(new URLSearchParams(url()).get('contact')).toBeNull();
  expect(peopleNotice()).toContain('no longer available');
  expect(listed()).toEqual(['anna-thread', 'other']);
  // A Contact merged into another answers its survivor: that is no longer the chosen Contact.
  contacts.set('c-old', { id: 'c-anna', displayName: 'Anna Lindqvist' });
  await mount('/inbox/unread?contact=c-old');
  await wait(1);
  expect(new URLSearchParams(url()).get('contact')).toBeNull();
  expect(peopleNotice()).toContain('no longer available');
});

// Value: protects=People applies on All and Unread only: Threads, Drafts and Sent draw no People trigger, Starred draws
// it unavailable (move-unread-starred-to-filters D3), and each ignores a contact in its address; fails_when=a filtered
// view reads with contactId or counts it as a filter; why_new=harmonize-inbox-view-controls 8.4
test('the filtered views draw no usable People filter and ignore contact=', async () => {
  withPeople();
  Object.assign(brief(), { inboxStarred: vi.fn(async () => ({ rows: [], nextCursor: null, conversationCount: 0 })) });
  await mount('/inbox/starred?contact=c-anna');
  expect(host.querySelector('[data-testid="inbox-people"]')?.getAttribute('aria-disabled')).toBe('true');
  expect(host.querySelector('[data-testid="inbox-people"]')?.textContent).not.toContain('Anna');
  // Starred itself is the one filter.
  expect(filtersLabel()).toBe('Filters, 1 active');
  await mount('/inbox/threads?contact=c-anna');
  expect(host.querySelector('[data-testid="inbox-people"]')).toBeNull();
  expect(filtersLabel()).toBe('Filters');
  expect(requests().every((request) => request.contactId === undefined)).toBe(true);
});

// ---- Favorites (compact-inbox-density-and-controls 3.4) ----
const viewTarget = async (label: string) => {
  await openSources();
  const view = document.querySelector<HTMLButtonElement>('[data-testid="inbox-view"]')!;
  await act(async () => view.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const item = [...document.querySelectorAll<HTMLElement>('.inbox-menu--views [role="menuitemradio"]')].find(
    (o) => o.querySelector('.inbox-menu__label')?.textContent === label,
  )!;
  await act(async () => item.click());
};

// Value: protects=`people=favorites` reads the list with `favorites: true` and no Contact, counts as 1 filter, and names
// Favorites on the trigger and in the list head; an address that also names a Contact sends the Contact only (Review
// Focus 3); fails_when=the read gets both narrowings, Favorites is not counted or named, or the head names nothing;
// why_new=compact-inbox-density-and-controls 3.4
test('people=favorites reads with favorites and names Favorites', async () => {
  withPeople();
  favoriteKeys = new Set(['anna-thread']);
  await mount('/inbox?people=favorites&mode=standard');
  expect(requests().at(-1)).toMatchObject({ favorites: true });
  expect(requests().at(-1)).not.toHaveProperty('contactId');
  expect(listed()).toEqual(['anna-thread']);
  expect(filtersLabel()).toBe('Filters, 1 active');
  expect(host.querySelector('[data-testid="inbox-people"]')?.getAttribute('aria-label')).toBe('People: Favorites');
  expect(listHead()).toBeUndefined();
  await mount('/inbox?people=favorites&contact=c-anna&mode=standard');
  expect(requests().at(-1)).toMatchObject({ contactId: 'c-anna' });
  expect(requests().at(-1)).not.toHaveProperty('favorites');
  expect(filtersLabel()).toBe('Filters, 1 active');
});

// Value: protects=the popup offers Favorites with the People page's Favorites total, read once the Filters row opens,
// and a choice writes `people=favorites` in place of a Contact; Clear filters removes it (spec "Favorite replaces a
// Contact"); fails_when=the count is read another way or not shown, both choices stay in the address, or Clear filters
// keeps Favorites; why_new=compact-inbox-density-and-controls 3.4
test('choosing Favorites replaces a Contact in the address, and Clear filters removes it', async () => {
  withPeople();
  favoriteKeys = new Set(['other']);
  await mount('/inbox?contact=c-anna');
  expect(favoritesPage).toHaveBeenCalledWith({ limit: 1 });
  await click('[data-testid="inbox-people"]');
  await wait(260);
  const favorites = [...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-people-option"]')].find(
    (b) => b.querySelector('.inbox-people__name')?.textContent === 'Favorites',
  )!;
  expect(favorites.querySelector('.inbox-people__count')?.textContent).toBe('4');
  await act(async () => favorites.click());
  const address = new URLSearchParams(url());
  expect(address.get('people')).toBe('favorites');
  expect(address.get('contact')).toBeNull();
  expect(requests().at(-1)).toMatchObject({ favorites: true });
  expect(listed()).toEqual(['other']);
  expect(filtersLabel()).toBe('Filters, 1 active');
  await act(async () => buttons('Clear filters').click());
  expect(new URLSearchParams(url()).get('people')).toBeNull();
  expect(requests().at(-1)).not.toHaveProperty('favorites');
});

// Value: protects=the popup's Favorites count is read again each time the People popup opens, so a Favorite added,
// removed or hidden since the Filters row opened shows; fails_when=the count is read only when the Filters row opens;
// why_new=review finding 5 (compact-inbox-density-and-controls)
test('the People popup reads the Favorites count again each time it opens', async () => {
  withPeople();
  await mount('/inbox');
  expect(favoritesPage).toHaveBeenCalledTimes(1);
  favoritesPage.mockResolvedValue({ items: [], total: 3, nextCursor: null, incompleteSources: [] });
  await click('[data-testid="inbox-people"]');
  await wait(260);
  expect(favoritesPage).toHaveBeenCalledTimes(2);
  const favorites = [...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-people-option"]')].find(
    (b) => b.querySelector('.inbox-people__name')?.textContent === 'Favorites',
  )!;
  expect(favorites.querySelector('.inbox-people__count')?.textContent).toBe('3');
});

// Value: protects=Favorites stays when Unread goes on, and Starred and Threads drop it (inbox-filters "Inbox views open
// from the toolbar", "Starred makes People unavailable"); fails_when=Unread loses Favorites or Starred or Threads keeps
// it; why_new=compact-inbox-density-and-controls 3.4, move-unread-starred-to-filters 3.4
test('the Unread toggle keeps Favorites, and Starred and Threads drop it', async () => {
  withPeople();
  Object.assign(brief(), { inboxStarred: vi.fn(async () => ({ rows: [], nextCursor: null, conversationCount: 0 })) });
  await mount('/inbox?people=favorites');
  await click('[data-testid="inbox-filter-unread"]');
  expect(path()).toBe('/inbox/unread');
  expect(new URLSearchParams(url()).get('people')).toBe('favorites');
  await mount('/inbox?people=favorites');
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/starred');
  expect(new URLSearchParams(url()).get('people')).toBeNull();
  await mount('/inbox?people=favorites');
  await viewTarget('Threads');
  expect(path()).toBe('/inbox/threads');
  expect(new URLSearchParams(url()).get('people')).toBeNull();
});

// Value: protects=Unread withholds Mark all read under Favorites, and the empty states name Favorites (spec "No
// Favorites", "Mark all read is withheld"); fails_when=Mark all read shows under Favorites, or an empty list reads as
// the unfiltered empty text; why_new=compact-inbox-density-and-controls 3.4
test('Favorites withholds Mark all read and names Favorites in the empty states', async () => {
  withPeople();
  seedUnread([['gmail', 'G', 9]]);
  await mount('/inbox/unread?people=favorites&mode=standard');
  expect(requests().at(-1)).toMatchObject({ unread: true, favorites: true });
  expect(markAllRead()).toBeNull();
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No unread messages in Inbox with a Favorite for this selection.',
  );
  await mount('/inbox?people=favorites&mode=standard');
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No conversations with a Favorite for this selection.',
  );
  bucketPages({ attention: [], muted: [] });
  await mount('/inbox?people=favorites&mode=prioritized');
  expect(host.querySelector('[data-testid="inbox-attention-bucket"] .brief-inbox__empty')?.textContent).toBe(
    'Nothing with a Favorite needs your attention for this selection.',
  );
});

// ---- Attachments (harmonize-inbox-view-controls 9.2) ----
const attachmentsToggle = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-attachments"]');
function withAttachments(): void {
  withPeople();
  rows = [group('with-file'), group('anna-thread'), group('plain')];
  attachmentKeys = new Set(['with-file', 'anna-thread']);
}

// Value: protects=Attachments reads the list with attachments, names the filter in the list head with the filtered
// counts, counts it on the Filters button and presses its toggle (spec "Mail with attachments"); fails_when=the read
// omits attachments, the head shows the sidebar's counts or leaves the filter out, or the toggle looks off;
// why_new=harmonize-inbox-view-controls 9.2
test('Attachments lists conversations with attachments and names the filter in the list head', async () => {
  withAttachments();
  await mount('/inbox?attachments=1&mode=standard');
  expect(requests().at(-1)).toMatchObject({ attachments: true, mode: 'standard' });
  expect(listed()).toEqual(['with-file', 'anna-thread']);
  expect(listHead()).toBeUndefined();
  expect(filtersLabel()).toBe('Filters, 1 active');
  expect(attachmentsToggle()?.getAttribute('aria-pressed')).toBe('true');
  expect(attachmentsToggle()?.classList.contains('brief-inbox__filter--active')).toBe(true);
  // People and Attachments combine: the head names both, and the read carries both.
  await mount('/inbox?contact=c-anna&attachments=1&mode=standard');
  expect(requests().at(-1)).toMatchObject({ attachments: true, contactId: 'c-anna' });
  expect(listed()).toEqual(['anna-thread']);
  expect(listHead()).toBeUndefined();
  expect(filtersLabel()).toBe('Filters, 2 active');
  // The reader opens a listed row as without the filter; the address keeps it.
  await click('[data-inbox-record="anna-thread"]');
  expect(url()).toContain('attachments=1');
  expect(reader.requests.at(-1)?.scope).not.toHaveProperty('attachments');
});

// Value: protects=the toggle puts attachments=1 in the address and reads under it, a source choice keeps it, and
// Clear filters clears it and keeps the sort; fails_when=the filter is lost on a source change, kept by Clear filters,
// or saved anywhere but the address; why_new=harmonize-inbox-view-controls 9.2
test('the Attachments toggle keeps attachments=1 in the address until it is turned off or cleared', async () => {
  withAttachments();
  await mount('/inbox?source=gmail');
  expect(attachmentsToggle()?.getAttribute('aria-pressed')).toBe('false');
  expect(listed()).toEqual(['with-file', 'anna-thread', 'plain']);
  await click('[data-testid="inbox-attachments"]');
  expect(new URLSearchParams(url()).get('attachments')).toBe('1');
  expect(requests().at(-1)).toMatchObject({ source: 'gmail', attachments: true });
  expect(listed()).toEqual(['with-file', 'anna-thread']);
  await chooseSource('All sources');
  expect(new URLSearchParams(url()).get('attachments')).toBe('1');
  await chooseSort('Oldest');
  expect(requests().at(-1)).toMatchObject({ attachments: true, sort: 'oldest' });
  await click('[data-testid="inbox-attachments"]');
  expect(new URLSearchParams(url()).get('attachments')).toBeNull();
  expect(requests().at(-1)).not.toHaveProperty('attachments');
  await click('[data-testid="inbox-attachments"]');
  await choosePerson('Anna Lindqvist');
  expect(filtersLabel()).toBe('Filters, 2 active');
  await act(async () => buttons('Clear filters').click());
  expect(new URLSearchParams(url()).get('attachments')).toBeNull();
  expect(new URLSearchParams(url()).get('contact')).toBeNull();
  expect(requests().at(-1)).not.toHaveProperty('attachments');
  expect(requests().at(-1)).toMatchObject({ sort: 'oldest' });
  expect(filtersLabel()).toBe('Filters');
});

// Value: protects=Unread withholds Mark all read while Attachments is on and offers it again once it is off (spec
// "Narrowing filter withholds Mark all read"); fails_when=Mark all read shows under Attachments, or does not return;
// why_new=harmonize-inbox-view-controls 9.2 (D9)
test('Mark all read is withheld while Attachments is on', async () => {
  withAttachments();
  seedUnread([['gmail', 'G', 9]]);
  await mount('/inbox/unread?attachments=1');
  expect(requests().at(-1)).toMatchObject({ unread: true, attachments: true });
  expect(markAllRead()).toBeNull();
  await click('[data-testid="inbox-attachments"]');
  expect(new URLSearchParams(url()).get('attachments')).toBeNull();
  expect(path()).toBe('/inbox/unread');
  expect(markAllRead()).not.toBeNull();
});

// Value: protects=Attachments applies on All and Unread only: Threads, Drafts and Sent draw no toggle, Starred draws it
// unavailable and off (move-unread-starred-to-filters D3), and each ignores attachments=1; fails_when=a filtered view
// reads with attachments or counts it as a filter; why_new=harmonize-inbox-view-controls 9.2
test('the filtered views draw no usable Attachments toggle and ignore attachments=1', async () => {
  withAttachments();
  Object.assign(brief(), { inboxStarred: vi.fn(async () => ({ rows: [], nextCursor: null, conversationCount: 0 })) });
  await mount('/inbox/starred?attachments=1');
  expect(attachmentsToggle()?.getAttribute('aria-disabled')).toBe('true');
  expect(attachmentsToggle()?.getAttribute('aria-pressed')).toBe('false');
  expect(filtersLabel()).toBe('Filters, 1 active');
  await mount('/inbox/threads?attachments=1');
  expect(attachmentsToggle()).toBeNull();
  expect(filtersLabel()).toBe('Filters');
  expect(requests().every((request) => request.attachments === undefined)).toBe(true);
});

// Value: protects=an empty list under Attachments names the filter, not the unfiltered empty text; fails_when=the empty
// state reads as if nothing were in the Inbox; why_new=harmonize-inbox-view-controls 9.2
test('an empty list under Attachments names the filter', async () => {
  withAttachments();
  attachmentKeys = new Set();
  await mount('/inbox?attachments=1&mode=standard');
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No conversations with attachments for this selection.',
  );
  await mount('/inbox/unread?contact=c-anna&attachments=1&mode=standard');
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No unread messages in Inbox with Anna Lindqvist and attachments for this selection.',
  );
});

test('changes only reader width and resets the choice for another selection', async () => {
  rows = [group('one'), group('two')];
  await mount('/inbox?source=gmail');
  await click('[data-inbox-record="one"]');
  const frame = host.querySelector('[data-testid="conversation-reader-frame"]');
  const detail = host.querySelector('[data-testid="reader-detail"]');
  const listNode = host.querySelector('.brief-inbox__list-pane');
  const session = reader.sessionKeys.at(-1),
    readsBefore = resolve.mock.calls.length;
  await click('[aria-label="Expand reader"]');
  expect(host.querySelector('.brief-inbox__workspace--expanded')).not.toBeNull();
  expect(host.querySelector('[data-testid="conversation-reader-frame"]')).toBe(frame);
  expect(host.querySelector('[data-testid="reader-detail"]')).toBe(detail);
  expect(host.querySelector('.brief-inbox__list-pane')).toBe(listNode);
  expect(reader.sessionKeys.at(-1)).toBe(session);
  expect(resolve).toHaveBeenCalledTimes(readsBefore);
  await click('[aria-label="Restore split view"]');
  expect(host.querySelector('.brief-inbox__workspace--expanded')).toBeNull();
  await click('[aria-label="Expand reader"]');
  await click('[data-inbox-record="two"]');
  expect(host.querySelector('.brief-inbox__workspace--expanded')).toBeNull();
  await act(async () => buttons('Back').click());
  expect(host.querySelector('.brief-inbox__workspace--expanded')).toBeNull();
});

test('offers one Sources trigger in the toolbar before any Filters controls open', async () => {
  await mount('/inbox');
  const toolbar = host.querySelector('[data-testid="inbox-toolbar"]');
  expect(toolbar?.querySelectorAll('[data-testid="inbox-sources"]')).toHaveLength(1);
  expect(toolbar?.querySelector('[data-testid="inbox-view"]')).toBeNull();
});

// ---- Unread and Starred in the Filters row (move-unread-starred-to-filters 3.3) ----
const unreadFilter = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-filter-unread"]');
const starredFilter = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-filter-starred"]');
const pressed = () => [unreadFilter()?.getAttribute('aria-pressed'), starredFilter()?.getAttribute('aria-pressed')];
function withStarred(rowsOut: Array<InboxConversationRow & { origins: StarOrigin[] }> = []) {
  const starred = vi.fn(async () => starredPage(rowsOut));
  Object.assign(brief(), { inboxStarred: starred, setInboxStar: vi.fn(async () => undefined) });
  return starred;
}
const starredRow = (id: string) => ({
  ...group(id),
  stars: ['gmail'] as StarOrigin[],
  starred: true,
  origins: ['gmail'] as StarOrigin[],
});

// Value: protects=each toggle transition opens its address of design Decision 1 on page 1 as a new history entry, keeps
// the source choice and Prioritized / Standard, counts on the Filters button, and Back restores the toggles (inbox-filters
// "Turn Unread on", "Unread and Starred together"); fails_when=a toggle opens another address, drops the source or the
// mode, reads the wrong list, is not counted, or Back does not restore it; why_new=move-unread-starred-to-filters 3.3
test('the Unread and Starred toggles move between the four addresses, and Back restores them', async () => {
  const starred = withStarred([starredRow('s1')]);
  await mount('/inbox?source=gmail&mode=standard');
  expect(pressed()).toEqual(['false', 'false']);
  expect(filtersLabel()).toBe('Filters, 1 active');
  await click('[data-testid="inbox-filter-unread"]');
  expect([path(), url()]).toEqual(['/inbox/unread', 'source=gmail&mode=standard']);
  expect(pressed()).toEqual(['true', 'false']);
  expect(filtersLabel()).toBe('Filters, 2 active');
  expect(requests().at(-1)).toMatchObject({ source: 'gmail', unread: true, mode: 'standard' });
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/starred');
  expect(new URLSearchParams(url()).get('unread')).toBe('1');
  expect(new URLSearchParams(url()).get('source')).toBe('gmail');
  expect(pressed()).toEqual(['true', 'true']);
  expect(filtersLabel()).toBe('Filters, 3 active');
  expect(starred).toHaveBeenLastCalledWith({
    choice: { kind: 'source', source: 'gmail', accountId: null },
    limit: 25,
    unread: true,
    dateBounds: expect.any(Object),
  });
  // Prioritized / Standard and Sort leave while Starred is on.
  expect(host.querySelector('[aria-label="Inbox view"]')).toBeNull();
  expect(host.querySelector('[data-testid="inbox-sort"]')).toBeNull();
  // Review focus: Starred off while Unread is on lands on Unread, not on All, in the mode it had.
  await click('[data-testid="inbox-filter-starred"]');
  expect([path(), url()]).toEqual(['/inbox/unread', 'source=gmail&mode=standard']);
  expect(pressed()).toEqual(['true', 'false']);
  await click('[data-testid="inbox-filter-unread"]');
  expect([path(), url()]).toEqual(['/inbox', 'source=gmail&mode=standard']);
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/starred');
  expect(new URLSearchParams(url()).get('unread')).toBeNull();
  expect(starred).toHaveBeenLastCalledWith({
    choice: { kind: 'source', source: 'gmail', accountId: null },
    limit: 25,
    dateBounds: expect.any(Object),
  });
  expect(pressed()).toEqual(['false', 'true']);
  await click('[data-testid="inbox-filter-unread"]');
  expect(path()).toBe('/inbox/starred');
  expect(new URLSearchParams(url()).get('unread')).toBe('1');
  // Back and Forward walk the same entries.
  await act(async () => buttons('Back').click());
  expect([path(), pressed()]).toEqual(['/inbox/starred', ['false', 'true']]);
  await act(async () => buttons('Back').click());
  expect([path(), url(), pressed()]).toEqual(['/inbox', 'source=gmail&mode=standard', ['false', 'false']]);
  await act(async () => buttons('Forward').click());
  expect([path(), pressed()]).toEqual(['/inbox/starred', ['false', 'true']]);
});

// Value: protects=a toggle keeps the focus on itself in the new page, and a later return to that entry (Back from another
// screen) does not move the focus to the toggle again (final review Minor 5); fails_when=the focus marker stays in the
// entry's route state, which Back restores; why_new=unify-inbox-stars final fix wave
test('a toggle keeps its focus; Back to its entry from another screen does not focus it again', async () => {
  withStarred([starredRow('s1')]);
  await mount('/inbox?mode=standard', true);
  await click('[data-testid="inbox-filter-unread"]');
  expect(path()).toBe('/inbox/unread');
  expect(document.activeElement).toBe(unreadFilter());
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/starred');
  expect(document.activeElement).toBe(starredFilter());
  await act(async () => buttons('Other').click());
  expect(path()).toBe('/contact/one');
  await act(async () => buttons('Destination Back').click());
  expect(path()).toBe('/inbox/starred');
  expect(document.activeElement).not.toBe(starredFilter());
});

// Value: protects=a toggle opens page 1 of its list (inbox-filters "Turning a toggle on or off SHALL open page 1");
// fails_when=the new list opens on the page the old one was on; why_new=move-unread-starred-to-filters 3.3
test('a toggle opens the new list on page 1', async () => {
  rows = Array.from({ length: 30 }, (_, index) => group(`item-${index}`));
  await mount('/inbox?source=gmail&mode=standard');
  await click('[data-testid="page-next"]');
  expect(pageNumber()).toBe('2');
  await click('[data-testid="inbox-filter-unread"]');
  expect(path()).toBe('/inbox/unread');
  expect(pageNumber()).toBe('1');
  expect(requests().at(-1)).not.toHaveProperty('cursor');
});

// Value: protects=Starred on clears a People choice and Attachments, shows both unavailable with the reason, and they
// stay clear after Starred goes off (inbox-filters "Starred makes People unavailable"; Review focus);
// fails_when=Starred keeps contact= or attachments=1, People or Attachments look available while Starred is on, or the
// Contact returns when Starred goes off; why_new=move-unread-starred-to-filters 3.3
test('Starred clears People and Attachments, which stay clear after Starred goes off', async () => {
  withAttachments();
  withStarred();
  await mount('/inbox?contact=c-anna&attachments=1&mode=standard');
  expect(filtersLabel()).toBe('Filters, 2 active');
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/starred');
  const params = new URLSearchParams(url());
  expect([params.get('contact'), params.get('people'), params.get('attachments')]).toEqual([null, null, null]);
  expect(filtersLabel()).toBe('Filters, 1 active');
  for (const control of [host.querySelector('[data-testid="inbox-people"]')!, attachmentsToggle()!]) {
    expect(control.getAttribute('aria-disabled')).toBe('true');
    expect(control.getAttribute('aria-description')).toBe('Not available with Starred');
  }
  expect(host.querySelector('[data-testid="inbox-people"]')?.textContent).toContain('People');
  await click('[data-testid="inbox-filter-starred"]');
  expect([path(), url()]).toEqual(['/inbox', 'mode=standard']);
  expect(filtersLabel()).toBe('Filters');
  expect(host.querySelector('[data-testid="inbox-people"]')?.getAttribute('aria-disabled')).toBeNull();
  expect(attachmentsToggle()?.getAttribute('aria-disabled')).toBeNull();
  expect(requests().at(-1)).not.toHaveProperty('contactId');
});

// Value: protects=Clear filters turns Unread and Starred off with the source choice and the other filters, and keeps
// All (inbox-filters "Clear filters"); fails_when=Clear filters leaves a toggle on, keeps unread=1, or opens another
// view; why_new=move-unread-starred-to-filters 3.3
test('Clear filters turns Unread and Starred off and opens All', async () => {
  withStarred();
  await mount('/inbox/starred?only=email&unread=1&mode=prioritized');
  expect(filtersLabel()).toBe('Filters, 3 active');
  await act(async () => buttons('Clear filters').click());
  expect([path(), url()]).toEqual(['/inbox', 'mode=prioritized']);
  expect(pressed()).toEqual(['false', 'false']);
  expect(filtersLabel()).toBe('Filters');
  await mount('/inbox/unread?only=email&mode=standard');
  await act(async () => buttons('Clear filters').click());
  expect([path(), url()]).toEqual(['/inbox', 'mode=standard']);
  expect(filtersLabel()).toBe('Filters');
});

// Value: protects=a source choice under Unread and Starred keeps both on (inbox-filters "SHALL keep the source choice");
// fails_when=a new source choice drops unread=1 from the Starred address; why_new=move-unread-starred-to-filters 3.3
test('a source choice keeps Unread on the Starred list', async () => {
  const starred = withStarred();
  await mount('/inbox/starred?unread=1');
  await chooseSource('Email only');
  expect(path()).toBe('/inbox/starred');
  expect(new URLSearchParams(url()).get('unread')).toBe('1');
  expect(starred).toHaveBeenLastCalledWith({
    choice: { kind: 'group', group: 'email' },
    limit: 25,
    unread: true,
    dateBounds: expect.any(Object),
  });
});

// Value: protects=a selected conversation that the new list does not hold stays open in the reader, with the other
// list's scope as its fallback (inbox-filters "A selected item that the new list does not hold SHALL stay open";
// Review focus); fails_when=a toggle closes the reader, drops record= or group=, or the reader can resolve only under
// the new list; why_new=move-unread-starred-to-filters 3.3
test('the open conversation stays in the reader when a toggle changes the list', async () => {
  withStarred();
  await mount('/inbox?source=gmail&mode=standard');
  await click('[data-inbox-record="one"]');
  expect(reader.requests.at(-1)?.recordId).toBe('one');
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/starred');
  expect(new URLSearchParams(url()).get('record')).toBe('one');
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('one');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'one', scope: { view: 'starred', source: 'gmail' } });
  expect(reader.fallbacks.at(-1)).toEqual({ mode: 'standard', unread: false, source: 'gmail' });
  await click('[data-testid="inbox-filter-unread"]');
  expect(new URLSearchParams(url()).get('record')).toBe('one');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'one', scope: { view: 'starred', unread: true } });
  expect(reader.fallbacks.at(-1)).toEqual({ mode: 'standard', unread: true, source: 'gmail' });
  await click('[data-testid="inbox-filter-starred"]');
  expect(path()).toBe('/inbox/unread');
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('one');
  expect(reader.requests.at(-1)).toMatchObject({ recordId: 'one', scope: { unread: true, source: 'gmail' } });
  expect(reader.fallbacks.at(-1)).toEqual({ view: 'starred', mode: 'standard', unread: true, source: 'gmail' });
});

// Value: protects=the toggles carry no count, whatever the Inbox counts hold (inbox-filters "Counts"); fails_when=a
// count returns to a toggle's name; why_new=refine-dock-citations-and-inbox-controls 2.2
test('the toggles are named Unread and Starred with no count', async () => {
  withStarred();
  await mount('/inbox');
  expect(unreadFilter()?.getAttribute('aria-label')).toBe('Unread');
  expect(starredFilter()?.getAttribute('aria-label')).toBe('Starred');
  await click('[data-testid="inbox-filter-starred"]');
  expect(unreadFilter()?.getAttribute('aria-label')).toBe('Unread');
  expect(starredFilter()?.getAttribute('aria-label')).toBe('Starred');
});

// Value: protects=an address with Unread or Starred on opens with the toggle pressed and never opens a closed Filters
// row, while the Filters button counts it (inbox-filters "Old Starred address"); fails_when=the row opens itself or the
// badge leaves the filter out; why_new=move-unread-starred-to-filters 3.3
test('an address with Starred on keeps a closed Filters row closed and counts the filter', async () => {
  withStarred();
  Object.assign(brief(), {
    inboxNavigation: async () => ({
      choice: { kind: 'all' },
      filtersShown: true,
      filtersRowShown: false,
      sort: 'newest',
    }),
  });
  await mount('/inbox/starred');
  expect(host.querySelector('[data-testid="inbox-filters-row"]')).toBeNull();
  expect(filtersLabel()).toBe('Filters, 1 active');
  await mount('/inbox/starred?unread=1');
  expect(host.querySelector('[data-testid="inbox-filters-row"]')).toBeNull();
  expect(filtersLabel()).toBe('Filters, 2 active');
  await click('[data-testid="inbox-filters-toggle"]');
  expect(pressed()).toEqual(['true', 'true']);
});

// Value: protects=Threads, Drafts and Sent show none of the four filters (inbox-filters "Threads, Drafts and Sent SHALL
// show none of these 4 filters"); fails_when=a toggle is drawn there; why_new=move-unread-starred-to-filters 3.3
test('Threads, Drafts and Sent draw no Unread or Starred toggle', async () => {
  for (const view of ['threads', 'drafts', 'sent']) {
    Object.assign(brief(), {
      inboxDrafts: vi.fn(async () => ({ rows: [], next: null })),
      inboxSent: vi.fn(async () => ({ rows: [], next: null })),
    });
    await mount(`/inbox/${view}`);
    expect([unreadFilter(), starredFilter()]).toEqual([null, null]);
  }
});

// Value: protects=Unread and Starred together withholds Mark all read and shows its own empty text (inbox-filters
// "Unread and Starred together"); fails_when=Mark all read shows on the narrowed Starred list, or the empty text reads
// as the full Starred list's; why_new=move-unread-starred-to-filters 3.3
test('Unread and Starred together withhold Mark all read and name the narrowing when empty', async () => {
  withStarred();
  seedUnread([['gmail', 'G', 9]]);
  await mount('/inbox/starred?unread=1');
  expect(markAllRead()).toBeNull();
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'No unread starred conversations for this selection.',
  );
});

// ─── Done counts and done rows (add-inbox-priorities 6.4) ──────────────────────────────────────────────────────────
/**
 * The done reads as main answers them over `doneMarks`: a row of `all` that left Needs your attention (no longer in
 * `buckets.attention`) counts as done in its group, in group order, until a Reset. With `grouped` false (matching off,
 * or no active priority) every done conversation counts in the Always group. `groups` are the active priorities, in
 * group order; listPriorities answers them with their group positions.
 */
function priorityDoneReads(
  all: InboxConversationRow[],
  buckets: { attention: InboxConversationRow[] },
  groups: InboxPriorityGroup[],
  grouped = true,
) {
  const resetKeys = new Set<string>();
  const rank = (id: string) => (id === 'always' ? Infinity : groups.findIndex((g) => g.id === id));
  const groupOf = (row: InboxConversationRow) => (grouped ? (row.priorityGroup?.id ?? 'always') : 'always');
  // Under Unread, only the done conversations with an unread message (main's `unread` scope).
  const done = (unread = false) =>
    all.filter(
      (row) =>
        !buckets.attention.some((w) => w.key === row.key) &&
        !resetKeys.has(row.key) &&
        (!unread || row.unreadCount > 0),
    );
  const listPriorityDoneCounts = vi.fn(async (scope: { unread?: boolean }) => {
    const counts = new Map<string, number>();
    for (const row of done(scope.unread)) counts.set(groupOf(row), (counts.get(groupOf(row)) ?? 0) + 1);
    return [...counts].sort(([a], [b]) => rank(a) - rank(b)).map(([groupId, count]) => ({ groupId, count }));
  });
  const listPriorityDoneConversations = vi.fn(async ({ groupId, unread }: { groupId: string; unread?: boolean }) => {
    const rows = done(unread).filter((row) => groupOf(row) === groupId);
    return { rows, nextCursor: null, generation: 'd', conversationCount: rows.length, messageCount: rows.length };
  });
  const listPriorities = vi.fn(async () => ({
    priorities: groups.flatMap((g, i) =>
      'text' in g
        ? [
            {
              id: g.id,
              quadrant: 1,
              rank: i,
              text: g.text,
              textUpdatedAt: 1,
              todayMarkedAt: g.today ? 1 : null,
              groupPosition: i,
            },
          ]
        : [],
    ),
    dayPrompt: false,
  }));
  Object.assign(brief(), { listPriorityDoneCounts, listPriorityDoneConversations, listPriorities });
  /** The new-day Reset: every count goes to 0, and the conversations done before stay out of the done lists. */
  const reset = () => done().forEach((row) => resetKeys.add(row.key));
  return { listPriorityDoneConversations, reset };
}
/** The attention list in order: a band as `# text` (with the done toggle label when present), a row box by its id. */
const attentionEntries = () =>
  [...host.querySelector('[data-testid="inbox-attention-list"]')!.children].flatMap((li) => {
    const band = li.querySelector(':scope > [data-testid="inbox-priority-group"]');
    const box = li.querySelector(':scope > .brief-inbox__item');
    const done = band?.querySelector('[data-testid="inbox-priority-done"]')?.textContent;
    return [
      ...(band ? [`# ${band.querySelector('h3')?.textContent}${done ? ` · ${done}` : ''}`] : []),
      ...(box ? [box.getAttribute('data-row-id')] : []),
    ];
  });
const doneButtonOf = (text: string) =>
  [...section('attention').querySelectorAll('[data-testid="inbox-priority-group"]')]
    .find((band) => band.querySelector('h3')?.textContent === text)
    ?.querySelector<HTMLButtonElement>('[data-testid="inbox-priority-done"]') ?? null;
const undoDone = (key: string) =>
  host.querySelector<HTMLButtonElement>(`[data-row-id="done:${key}"] button[data-testid="inbox-row-undo-done"]`);
/** Subscribes the page's Inbox change listeners, and sends one change to all of them. */
function inboxChanges() {
  const listeners = new Set<(change: unknown) => void>();
  Object.assign(brief(), {
    onInboxLocalChanged: (cb: (change: unknown) => void) => (listeners.add(cb), () => listeners.delete(cb)),
  });
  return async (kind: string) => {
    await act(async () => listeners.forEach((cb) => cb({ sequence: 9, kind, accountIds: [] })));
    await settle();
  };
}

// Value: protects=scenario "Count goes up": Done on a row of a group that showed no done button removes the row and
// draws "1 done" at the right of that group's subheader; fails_when=no button shows, it counts in another group, or it
// shows before any Done; why_new=add-inbox-priorities 6.4
test('Count goes up: Done on a row of a group with no done button shows "1 done" on its subheader', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), shipRelease),
    inGroup(attended('a2', waitingAttention()), shipRelease),
    inGroup(attended('a3', waitingAttention()), alwaysGroup),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [shipRelease]);
  await mount('/inbox?mode=prioritized');
  expect(attentionEntries()).toEqual(['# Ship the release', 'a1', 'a2', '# Always', 'a3']);
  await clickRowDone('a1');
  expect(attentionEntries()).toEqual(['# Ship the release · Show done items (1)', 'a2', '# Always', 'a3']);
  const button = doneButtonOf('Ship the release')!;
  expect(button.tagName).toBe('BUTTON');
  expect(button.getAttribute('aria-expanded')).toBe('false');
  // The section's own count does not change for a done row: it was never a waiting row.
  expect(sectionSummary('attention')).toBe('2 waiting for you · 6 messages');
});

// Value: protects=scenario "Show and undo": "3 done" shows the 3 done conversations under the group's waiting rows,
// marked done, each with a control named for its row; taking back one Done returns it to the waiting rows, the button
// says "2 done", and focus moves to the next done row; done rows are read only once the button is on;
// fails_when=the done rows are read up front, show elsewhere, carry a Done button, the undo control has no row name,
// the row does not return, or focus drops to the body; why_new=add-inbox-priorities 6.4
test('Show and undo: "3 done" shows the done rows, and an undo returns one and says "2 done"', async () => {
  const all = [
    ...['a1', 'a2', 'a3', 'a4'].map((id) => inGroup(attended(id, waitingAttention()), shipRelease)),
    inGroup(attended('a5', waitingAttention()), alwaysGroup),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const { undoConversationDone } = doneMarks(buckets);
  const { listPriorityDoneConversations } = priorityDoneReads(all, buckets, [shipRelease]);
  await mount('/inbox?mode=prioritized');
  for (const id of ['a1', 'a2', 'a3']) await clickRowDone(id);
  expect(attentionEntries()).toEqual(['# Ship the release · Show done items (3)', 'a4', '# Always', 'a5']);
  expect(listPriorityDoneConversations).not.toHaveBeenCalled();
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual([
    '# Ship the release · Hide done items (3)',
    'done:a1',
    'done:a2',
    'done:a3',
    'a4',
    '# Always',
    'a5',
  ]);
  const button = doneButtonOf('Ship the release')!;
  expect(button.getAttribute('aria-expanded')).toBe('true');
  const controlled = button.getAttribute('aria-controls')!.split(' ');
  expect(
    controlled.map((id) => document.getElementById(id)?.querySelector('[data-row-id]')?.getAttribute('data-row-id')),
  ).toEqual(['done:a1', 'done:a2', 'done:a3']);
  const doneBox = host.querySelector<HTMLElement>('[data-row-id="done:a2"]')!;
  expect(doneBox.className).toBe('brief-inbox__item');
  expect(doneBox.parentElement?.tagName).toBe('LI');
  const record = doneBox.querySelector<HTMLElement>(':scope > [data-testid="inbox-row"]')!;
  expect(record.textContent).toContain('Done: ');
  expect(record.classList.contains('inbox-row--done')).toBe(true);
  expect(doneBox.querySelector('[data-testid="inbox-row-done"]')).toBeNull();
  expect(undoDone('a2')!.getAttribute('aria-label')).toBe('Undo Done: a2');
  act(() => undoDone('a2')!.focus());
  await act(async () => undoDone('a2')!.click());
  await settle();
  expect(undoConversationDone.mock.calls).toEqual([[all[1]!.conversation]]);
  expect(attentionEntries()).toEqual([
    '# Ship the release · Hide done items (2)',
    'done:a1',
    'done:a3',
    'a2',
    'a4',
    '# Always',
    'a5',
  ]);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="done:a3"] [data-testid="inbox-row"]'));
  // Hide: activating the button again hides the done rows.
  await act(async () => doneButtonOf('Ship the release')!.click());
  expect(attentionEntries()).toEqual(['# Ship the release · Show done items (2)', 'a2', 'a4', '# Always', 'a5']);
  expect(doneButtonOf('Ship the release')!.getAttribute('aria-expanded')).toBe('false');
});

// Value: protects=focus after taking back the last done row goes to the group's button, and after Done on a waiting
// row the existing focus rule stays (the next waiting row, never a done row); fails_when=focus lands on a done row or
// the body; why_new=6.4 controller resolution
test('focus after an undo and after a Done skips the done rows the right way', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), shipRelease),
    inGroup(attended('a2', waitingAttention()), shipRelease),
    inGroup(attended('a3', waitingAttention()), alwaysGroup),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [shipRelease]);
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'a2', '# Always', 'a3']);
  // Done on a2 while the list is open: the group keeps only done rows, and focus goes to the next waiting row, a3.
  act(() => rowDone('a2')!.focus());
  await act(async () => rowDone('a2')!.click());
  await settle();
  expect(attentionEntries()).toEqual([
    '# Ship the release · Hide done items (2)',
    'done:a1',
    'done:a2',
    '# Always',
    'a3',
  ]);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="a3"] [data-testid="inbox-row"]'));
  // Undo on the last done row: there is no next done row, so focus goes to the group's button.
  act(() => undoDone('a2')!.focus());
  await act(async () => undoDone('a2')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'a2', '# Always', 'a3']);
  expect(document.activeElement).toBe(doneButtonOf('Ship the release'));
});

// Value: protects=scenario "Only done conversations left": a group with no waiting row and a count above 0 still shows
// its subheader with "2 done", in its own entry at its place in the group order, with its done rows under it when on;
// fails_when=the subheader leaves with the last row, shows at the end, or the list counts it as a row;
// why_new=add-inbox-priorities 6.4
test('Only done conversations left: the subheader still shows with "2 done" and no waiting row', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), hireToday),
    inGroup(attended('a2', waitingAttention()), shipRelease),
    inGroup(attended('a3', waitingAttention()), shipRelease),
    inGroup(attended('a4', waitingAttention()), alwaysGroup),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [hireToday, shipRelease]);
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a2');
  await clickRowDone('a3');
  expect(attentionEntries()).toEqual([
    '# Today: Hire a platform lead',
    'a1',
    '# Ship the release · Show done items (2)',
    '# Always',
    'a4',
  ]);
  const band = doneButtonOf('Ship the release')!.closest('li')!;
  expect(band.querySelector('.brief-inbox__item')).toBeNull();
  expect(band.getAttribute('role')).toBe('presentation');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual([
    '# Today: Hire a platform lead',
    'a1',
    '# Ship the release · Hide done items (2)',
    'done:a2',
    'done:a3',
    '# Always',
    'a4',
  ]);
  // Every waiting row done: the bands stay, and the section says nothing waits.
  await clickRowDone('a1');
  await clickRowDone('a4');
  expect(attentionEntries()).toEqual([
    '# Today: Hire a platform lead · Show done items (1)',
    '# Ship the release · Hide done items (2)',
    'done:a2',
    'done:a3',
    '# Always · Show done items (1)',
  ]);
  expect(host.querySelector('.brief-inbox__empty')?.textContent).toBe(
    'Nothing needs your attention for this selection.',
  );
});

// Value: protects=scenario "After a reset": Reset in the new-day prompt (a `priorities` change) sets every count to 0,
// so no group shows a done button, and a Done after it makes its group show "1 done"; fails_when=an old count stays,
// or a later Done counts the conversations done before the reset; why_new=add-inbox-priorities 6.4
test('After a reset: no group shows a done button, and a later Done shows "1 done"', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), shipRelease),
    inGroup(attended('a2', waitingAttention()), shipRelease),
    inGroup(attended('a3', waitingAttention()), alwaysGroup),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  const { reset } = priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'a2', '# Always', 'a3']);
  reset();
  await send('priorities');
  expect(attentionEntries()).toEqual(['# Ship the release', 'a2', '# Always', 'a3']);
  expect(section('attention').querySelector('[data-testid="inbox-priority-done"]')).toBeNull();
  await clickRowDone('a3');
  expect(attentionEntries()).toEqual(['# Ship the release', 'a2', '# Always · Show done items (1)']);
});

// Value: protects="When matching is off or no priority is active ... the Always subheader SHALL show only when its done
// count is greater than 0": with no grouped row, nothing shows until a Done, then only the Always subheader, after the
// rows; fails_when=a subheader shows with a count of 0, or a priority's subheader shows; why_new=6.4
test('with matching off only the Always subheader can show, and only with a count above 0', async () => {
  const all = [attended('a1', waitingAttention()), attended('a2', waitingAttention())];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [], false);
  await mount('/inbox?mode=prioritized');
  expect(attentionEntries()).toEqual(['a1', 'a2']);
  await clickRowDone('a1');
  expect(attentionEntries()).toEqual(['a2', '# Always · Show done items (1)']);
});

// Value: protects=a done row opens its conversation like any row (in Standard Inbox, where done messages stay
// readable), and a re-read on `attention-done` keeps the open list open with its rows; fails_when=the done row opens
// nothing, opens under Needs your attention (where it does not resolve), or a re-read closes the list;
// why_new=add-inbox-priorities 6.4
test('a done row opens its conversation, and a re-read keeps the done list open', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), shipRelease),
    inGroup(attended('a2', waitingAttention()), shipRelease),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  await click('[data-row-id="done:a1"] [data-testid="inbox-row"]');
  expect(url()).toContain('record=a1');
  expect(url()).toContain('bucket=done');
  expect(url()).toContain('mode=prioritized');
  expect(reader.requests.at(-1)?.scope).toMatchObject({ mode: 'standard' });
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('a1');
  expect(host.querySelector('[data-row-id="done:a1"] [data-testid="inbox-row"]')?.getAttribute('aria-pressed')).toBe(
    'true',
  );
  await send('attention-done');
  expect(doneButtonOf('Ship the release')!.getAttribute('aria-expanded')).toBe('true');
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'a2']);
});

// Value: protects=review Important 2: a failed done-list read says so under the group's waiting rows, announced, with
// Retry, and the button stays expanded; Retry reads again and draws the rows; fails_when=an open list shows no rows,
// no error and no Retry; why_new=6.4 fix round 1
test('a failed done-list read shows "Could not load done conversations." with Retry', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), shipRelease),
    inGroup(attended('a2', waitingAttention()), shipRelease),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  const { listPriorityDoneConversations } = priorityDoneReads(all, buckets, [shipRelease]);
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  listPriorityDoneConversations.mockRejectedValueOnce(new Error('reader offline'));
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  const failure = section('attention').querySelector<HTMLElement>('[data-testid="inbox-done-error"]')!;
  expect(failure.getAttribute('role')).toBe('alert');
  expect(failure.textContent).toBe('Could not load done conversations. Retry');
  // The retry line uses the same position as the done rows.
  expect(failure.closest('li')?.nextElementSibling?.querySelector('[data-row-id="a2"]')).not.toBeNull();
  expect(doneButtonOf('Ship the release')!.getAttribute('aria-expanded')).toBe('true');
  // A Retry that fails again: the same alert stays mounted (not announced again), and the focus is on the button.
  listPriorityDoneConversations.mockRejectedValueOnce(new Error('reader offline'));
  const retry = failure.querySelector('button')!;
  act(() => retry.focus());
  await act(async () => retry.click());
  await settle();
  expect(failure.isConnected).toBe(true);
  expect(document.activeElement).toBe(doneButtonOf('Ship the release'));
  // A Retry in flight: the line stays and its Retry is unavailable, so no second read starts.
  let release!: () => void;
  const late = new Promise<void>((resolve) => (release = resolve));
  const read = listPriorityDoneConversations.getMockImplementation()!;
  listPriorityDoneConversations.mockImplementationOnce(async (request) => (await late, read(request)));
  await act(async () => failure.querySelector('button')!.click());
  await settle();
  expect(failure.isConnected).toBe(true);
  expect(failure.querySelector('button')!.getAttribute('aria-disabled')).toBe('true');
  const reads = listPriorityDoneConversations.mock.calls.length;
  await act(async () => failure.querySelector('button')!.click());
  expect(listPriorityDoneConversations.mock.calls.length).toBe(reads);
  release();
  await settle();
  expect(section('attention').querySelector('[data-testid="inbox-done-error"]')).toBeNull();
  expect(document.activeElement).toBe(doneButtonOf('Ship the release'));
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'a2']);
});

// Value: protects=review B-fix 7: a focused Retry on the done-list failure line keeps the focus while a background
// read runs, and a click then sends nothing; fails_when=the read disables the button and the focus falls to the body;
// why_new=final review
test('a focused done-list Retry keeps the focus while a background read runs', async () => {
  const all = [
    inGroup(attended('a1', waitingAttention()), shipRelease),
    inGroup(attended('a2', waitingAttention()), shipRelease),
  ];
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  const { listPriorityDoneConversations } = priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox?mode=prioritized');
  await clickRowDone('a1');
  listPriorityDoneConversations.mockRejectedValueOnce(new Error('reader offline'));
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  const retry = section('attention').querySelector<HTMLButtonElement>('[data-testid="inbox-done-error"] button')!;
  act(() => retry.focus());
  let release!: () => void;
  const late = new Promise<void>((resolve) => (release = resolve));
  const read = listPriorityDoneConversations.getMockImplementation()!;
  listPriorityDoneConversations.mockImplementationOnce(async (request) => (await late, read(request)));
  await send('attention-done');
  expect(retry.getAttribute('aria-disabled')).toBe('true');
  expect(document.activeElement).toBe(retry);
  const reads = listPriorityDoneConversations.mock.calls.length;
  await act(async () => retry.click());
  expect(listPriorityDoneConversations.mock.calls.length).toBe(reads);
  expect(document.activeElement).toBe(retry);
  release();
  await settle();
});

// Value: protects=fix round 2 small item 1: a failure line from an earlier re-read does not drop the focus move of an
// undo started after it; fails_when=the focus stays on the body after the undo lands; why_new=6.4 fix round 2
test('a stale failure line does not drop the focus move of a later undo', async () => {
  const all = ['a1', 'a2', 'a3', 'a4'].map((id) => inGroup(attended(id, waitingAttention()), shipRelease));
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  const { listPriorityDoneConversations } = priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox?mode=prioritized');
  for (const id of ['a1', 'a2', 'a3']) await clickRowDone(id);
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  // A background re-read fails: the rows stay, with the failure line.
  listPriorityDoneConversations.mockRejectedValueOnce(new Error('reader offline'));
  await send('attention-done');
  expect(section('attention').querySelector('[data-testid="inbox-done-error"]')).not.toBeNull();
  act(() => undoDone('a1')!.focus());
  await act(async () => undoDone('a1')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (2)', 'done:a2', 'done:a3', 'a1', 'a4']);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="done:a2"] [data-testid="inbox-row"]'));
});

// Value: protects=fix round 2 small item 2: the toast's Undo is the other undo path, and it lets a held done row go,
// so no ghost row stays in the done list under Unread; fails_when=the held row stays after the toast's Undo;
// why_new=6.4 fix round 2
test("under Unread the toast's Undo lets a held done row go", async () => {
  const all = ['a1', 'a2', 'a3'].map((id) => inGroup(attended(id, waitingAttention()), shipRelease));
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox/unread?mode=prioritized');
  await clickRowDone('a1');
  await clickRowDone('a2');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  await click('[data-row-id="done:a1"] [data-testid="inbox-row"]');
  all[0] = { ...all[0]!, unreadCount: 0, targetUnread: false };
  await send('attention-done');
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'done:a2', 'a3']);
  // The toast of a1's Done: its Undo returns a1 to the waiting rows, and the held row leaves the done list.
  await act(async () => toasts[0]!.action!.run());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a2', 'a1', 'a3']);
});

// Value: protects=review Important 2 and small item 2: a failed re-read after an undo clears the pending focus move, so
// a later read never pulls the focus; a failed undo's Retry moves the focus as a first try does; fails_when=the focus
// jumps later, or a Retry leaves it on the body; why_new=6.4 fix round 1
test('a failed undo or re-read keeps the focus rules: Retry moves it, a failed re-read drops the move', async () => {
  const all = ['a1', 'a2', 'a3', 'a4'].map((id) => inGroup(attended(id, waitingAttention()), shipRelease));
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  const { undoConversationDone } = doneMarks(buckets);
  const { listPriorityDoneConversations } = priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox?mode=prioritized');
  for (const id of ['a1', 'a2', 'a3']) await clickRowDone(id);
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  // The undo fails: the row stays, the page offers Retry, and Retry moves the focus as a first try does.
  undoConversationDone.mockRejectedValueOnce(new Error('write failed'));
  act(() => undoDone('a1')!.focus());
  await act(async () => undoDone('a1')!.click());
  await settle();
  expect(host.querySelector('[data-testid="inbox-row-action-error"]')?.textContent).toContain(
    'Could not undo Done for now.',
  );
  const retry = host.querySelector<HTMLButtonElement>('[data-testid="inbox-row-action-error"] button')!;
  act(() => retry.focus());
  await act(async () => retry.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (2)', 'done:a2', 'done:a3', 'a1', 'a4']);
  expect(document.activeElement).toBe(host.querySelector('[data-row-id="done:a2"] [data-testid="inbox-row"]'));
  // The undo lands but the list's re-reads fail (the undo's own and the one of the section's new generation): the move
  // is dropped, so the next read does not pull the focus.
  listPriorityDoneConversations
    .mockRejectedValueOnce(new Error('reader offline'))
    .mockRejectedValueOnce(new Error('reader offline'));
  act(() => undoDone('a2')!.focus());
  await act(async () => undoDone('a2')!.click());
  await settle();
  expect(section('attention').querySelector('[data-testid="inbox-done-error"]')).not.toBeNull();
  act(() => (document.activeElement as HTMLElement | null)?.blur());
  await send('attention-done');
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a3', 'a2', 'a1', 'a4']);
  expect(document.activeElement).toBe(document.body);
});

// Value: protects=review small item 1: under Unread, a done row the user opens (so reads) stays in its done list, read,
// until an explicit list read, as a chosen waiting row does; fails_when=the next refresh drops the open, selected row;
// why_new=6.4 fix round 1
test('under Unread an opened done row stays in its done list until the list is hidden', async () => {
  const all = ['a1', 'a2', 'a3'].map((id) => inGroup(attended(id, waitingAttention()), shipRelease));
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [shipRelease]);
  const send = inboxChanges();
  await mount('/inbox/unread?mode=prioritized');
  await clickRowDone('a1');
  await clickRowDone('a2');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  await click('[data-row-id="done:a1"] [data-testid="inbox-row"]');
  // Main now reads a1 as read, so the Unread done list no longer holds it.
  all[0] = { ...all[0]!, unreadCount: 0, targetUnread: false };
  await send('attention-done');
  // The count follows main (1 unread done conversation); the opened row stays at its place, drawn read.
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a1', 'done:a2', 'a3']);
  const opened = host.querySelector('[data-row-id="done:a1"] [data-testid="inbox-row"]')!;
  expect(opened.getAttribute('aria-pressed')).toBe('true');
  expect(opened.hasAttribute('data-unread')).toBe(false);
  // Hiding and showing the list again is an explicit list read: the hold goes.
  await act(async () => doneButtonOf('Ship the release')!.click());
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a2', 'a3']);
});

// Value: protects=review B-I2 sequence A at the page: under Unread, a done row read in the reader leaves the Unread
// done count once the section accepts the read's new generation, with no Done anywhere; fails_when=the button keeps
// "2 done" while the shown list holds 1 row; why_new=final review
test('under Unread the done count follows a read through the section generation', async () => {
  const all = ['a1', 'a2', 'a3'].map((id) => inGroup(attended(id, waitingAttention()), shipRelease));
  const buckets = {
    attention: [...all],
    'caught-up': [] as InboxConversationRow[],
    muted: [] as InboxConversationRow[],
  };
  bucketPages(buckets);
  // As main does: a committed read moves the attention generation.
  let readMoved = '';
  const page = list.getMockImplementation()!;
  list.mockImplementation(async (request: InboxConversationRequest) => {
    const answer = (await page(request)) as InboxConversationPage;
    return { ...answer, generation: `${answer.generation}${readMoved}` };
  });
  annaContact();
  doneMarks(buckets);
  priorityDoneReads(all, buckets, [shipRelease]);
  await mount('/inbox/unread?mode=prioritized');
  await clickRowDone('a1');
  await clickRowDone('a2');
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (2)', 'done:a1', 'done:a2', 'a3']);
  await click('[data-row-id="done:a1"] [data-testid="inbox-row"]');
  all[0] = { ...all[0]!, unreadCount: 0, targetUnread: false };
  readMoved = '-read';
  await act(async () => window.dispatchEvent(new Event(READ_STATE_CHANGED)));
  await settle();
  await act(async () => doneButtonOf('Ship the release')!.click());
  await act(async () => doneButtonOf('Ship the release')!.click());
  await settle();
  expect(attentionEntries()).toEqual(['# Ship the release · Hide done items (1)', 'done:a2', 'a3']);
});
