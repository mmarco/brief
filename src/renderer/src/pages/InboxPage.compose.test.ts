// @vitest-environment jsdom
/**
 * New message and Edit draft in the Inbox reader pane (add-gmail-compose task 6.4): `/inbox/compose` and
 * `/inbox/compose?draft=<recordId>`, the account each opens on (R56), and what their visits keep.
 */
import React, { act } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { InspectionSummary } from '../../../shared/web/sourceInspection';
import type {
  InboxConversationPage,
  InboxConversationRow,
  InboxSourceChoice,
  InboxTargetRequest,
} from '../../../shared/web/inboxConversations';
import type { ComposeAccount, ComposeSession, ComposeTarget } from '../../../shared/web/emailCompose';
import { brief, setBriefForTests } from '../lib/brief.js';
import { claimComposer, focusNewComposer, type ComposerHandle } from '../lib/composeRegistry';
import { warmPages } from '../lib/warmPages';
import {
  NavigationHistoryProvider,
  useNavigationNavigate,
  useOptionalNavigationHistory,
} from '../lib/navigationHistoryContext.js';
import { InboxChoiceProvider } from '../lib/inboxChoice';
import { InboxNav } from '../components/sidebar/InboxNav';
import { inboxFilterCounts } from '../lib/useInboxFilterCounts';

/** Every value any visit's metadata was given, to prove none carries a message's fields. */
const visitWrites = vi.hoisted(() => ({ values: [] as unknown[] }));
vi.mock('../lib/navigationVisitState', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/navigationVisitState')>();
  return {
    ...actual,
    createNavigationVisitState: () => {
      const store = actual.createNavigationVisitState();
      return {
        ...store,
        set<T>(visitId: string, slot: string, value: T): void {
          visitWrites.values.push(value);
          store.set(visitId, slot, value);
        },
        update<T>(visitId: string, slot: string, change: (current: T | undefined) => T | undefined): void {
          store.update<T>(visitId, slot, (current) => {
            const next = change(current);
            visitWrites.values.push(next);
            return next;
          });
        },
      };
    },
  };
});
vi.mock('../lib/chatState', () => ({ useChatState: () => ({ jobs: [], revision: 0, summaries: [] }) }));
// The page owns which pane shows; the reader's own loading has its tests.
vi.mock('../components/inbox/InboxConversationReader', () => ({
  InboxConversationReader: (props: { request: InboxTargetRequest }) =>
    React.createElement('div', { 'data-testid': 'reader-detail' }, props.request.recordId),
}));
// A local chat draft's editor (R46): its own composer has its tests; here only whether it is mounted matters.
vi.mock('./chat/ChatComposePage', () => ({
  LocalDraftEditor: (props: { id: string }) =>
    React.createElement('div', { 'data-testid': 'inbox-local-draft' }, props.id),
}));
const { InboxPage } = await import('./InboxPage');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summary = (source: InspectionSummary['source'], accountId: string, label = accountId): InspectionSummary => ({
  source,
  accountId,
  label,
  count: 3,
  phase: 'complete',
  enabled: true,
  lastSuccess: null,
  lowerBound: null,
  pendingBodies: 0,
  pendingAttachments: 0,
  failedAttachments: 0,
});
const group = (id: string): InboxConversationRow => ({
  key: id,
  conversation: { source: 'gmail', accountId: 'G1', identity: { kind: 'native', id } },
  representative: {
    id: `preview-${id}`,
    source: 'gmail',
    accountId: 'G1',
    title: id,
    preview: `Preview ${id}`,
    timestamp: 2,
    context: 'personal',
    unread: false,
  },
  targetId: id,
  targetUnread: false,
  messageCount: 1,
  unreadCount: 0,
  stars: [],
  starred: false,
  priorityGroup: null,
});

let host: HTMLDivElement;
let root: Root;
let saved: InboxSourceChoice;
let summaries: InspectionSummary[];
let sendable: ComposeAccount[];
let refuse: boolean;
let opens: ComposeTarget[];
let closes: string[];
let heldSession: ComposeSession | null;
let inspect: ReturnType<typeof vi.fn>;

function Controls(): JSX.Element {
  const { pathname, search } = useLocation();
  const history = useOptionalNavigationHistory();
  const open = useNavigationNavigate('drilldown');
  return React.createElement(
    'div',
    null,
    React.createElement('button', { onClick: () => open('/inbox/compose') }, 'Compose here'),
    React.createElement('button', { onClick: () => open('/inbox/compose?draft=new') }, 'Edit draft new'),
    React.createElement('output', { 'data-testid': 'where' }, `${pathname}${search}`),
    React.createElement('output', { 'data-testid': 'back-label' }, history?.back?.label ?? ''),
    React.createElement('button', { onClick: () => history?.go(-1) }, 'Destination Back'),
  );
}

async function mount(route: string): Promise<void> {
  const [pathname, query] = route.split('?');
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: pathname!, search: query ? `?${query}` : '' }] },
        React.createElement(
          InboxChoiceProvider,
          null,
          React.createElement(
            NavigationHistoryProvider,
            null,
            React.createElement(
              Routes,
              null,
              React.createElement(Route, { path: '/inbox', element: React.createElement(InboxPage) }),
              React.createElement(Route, { path: '/inbox/:view', element: React.createElement(InboxPage) }),
              React.createElement(Route, { path: '*', element: null }),
            ),
            React.createElement(Controls),
            React.createElement(InboxNav, { onNavigate: () => undefined }),
          ),
        ),
      ),
    ),
  );
  await settle();
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i += 1) await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
};
const where = (): string | null | undefined => host.querySelector('[data-testid="where"]')?.textContent;
const composer = (): HTMLElement | null => host.querySelector('.mail-composer--pane');
const dialog = (): HTMLElement | null => document.body.querySelector('[role="dialog"]');
const button = (name: string): HTMLButtonElement =>
  [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === name)!;

beforeEach(() => {
  // The list keeps its rows in view as they load (jsdom has no scrolling).
  vi.spyOn(window, 'scrollBy').mockImplementation(() => {});
  warmPages.clear();
  visitWrites.values = [];
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  saved = { kind: 'all' };
  summaries = [summary('gmail', 'G1', 'one@example.com'), summary('gmail', 'G2', 'two@example.com')];
  sendable = [
    { accountId: 'G1', address: 'one@example.com', provider: 'gmail' },
    { accountId: 'G2', address: 'two@example.com', provider: 'gmail' },
  ];
  refuse = false;
  opens = [];
  closes = [];
  heldSession = null;
  inspect = vi.fn(async (recordId: string) => ({
    id: recordId,
    source: 'gmail',
    accountId: 'G2',
    accountLabel: 'two@example.com',
  }));
  inboxFilterCounts.accept(
    summaries.map((s) => ({
      source: 'gmail' as const,
      accountId: s.accountId!,
      all: 3,
      unread: 0,
      threadsWithNewReplies: 0,
      starred: 0,
      drafts: 0,
      sent: 0,
    })),
  );
  setBriefForTests({
    inboxNavigation: async () => ({ choice: saved, filtersShown: true, filtersRowShown: true, sort: 'newest' }),
    setInboxNavigation: async (n: unknown) => n,
    onInboxLocalChanged: () => () => {},
    onConnectorStatusChanged: () => () => {},
    onSourceDataChanged: () => () => {},
    inspectionSummaries: async () => summaries,
    inboxAccountCounts: async () => summaries.map((s) => ({ source: s.source, accountId: s.accountId, count: 3 })),
    listSourceSyncStatus: async () => [],
    // The Filters row's People popup reads the Favorites total once the row opens.
    listPeopleFavoritesPage: async () => ({ items: [], total: 0, nextCursor: null, incompleteSources: [] }),
    listInboxConversations: async (): Promise<InboxConversationPage> => ({
      rows: [group('one')],
      nextCursor: null,
      generation: 'v1',
      conversationCount: 1,
      messageCount: 1,
    }),
    resolveInboxConversationTarget: async () => null,
    inboxStarred: async () => ({
      rows: [],
      nextCursor: null,
      generation: 'v1',
      conversationCount: 0,
      messageCount: 0,
      unknownSources: [],
    }),
    setRecordRead: async () => {},
    inspectContent: inspect,
    composeAccounts: async () => sendable,
    composeOpen: async (target: ComposeTarget): Promise<ComposeSession> => {
      opens.push(target);
      if (refuse) throw new Error("Error invoking remote method 'brief:composeOpen': Error: compose-not-allowed");
      const accountId = target.kind === 'new' ? target.accountId : 'G2';
      const composeId = `c${opens.length}`;
      const revision = 1;
      const session: ComposeSession = {
        composeId,
        accountId,
        provider: 'gmail',
        kind: target.kind === 'resume' ? 'draft' : target.kind,
        from: sendable.find((a) => a.accountId === accountId)?.address ?? 'two@example.com',
        target,
        fields: { to: '', cc: '', bcc: '', subject: target.kind === 'draft' ? 'Plans' : '', markdown: '' },
        revision,
        localSavedRevision: revision,
        providerSavedRevision: revision,
        capabilities: {
          newMessage: true,
          reply: true,
          replyAll: true,
          forward: true,
          editDraft: true,
          unavailableReason: null,
        },
        attachments: [],
        status: {
          composeId,
          revision,
          localSavedRevision: revision,
          providerSavedRevision: revision,
          operationId: 'op',
          state: 'saved',
        },
        reused: false,
      };
      heldSession = session;
      return session;
    },
    composeClose: async (composeId: string) => {
      closes.push(composeId);
      return { kind: 'closed', localSavedRevision: 1, providerSavedRevision: 1 };
    },
    composeAbandon: async () => {},
    composeSave: async () => {
      throw new Error('unexpected save');
    },
    composeFlush: async () => heldSession,
    onComposeStatus: () => () => {},
    onComposeQuit: () => () => {},
    enableMailSending: async () => ({ allowed: false }),
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  inboxFilterCounts.clear();
  vi.restoreAllMocks();
});

test('the legacy pane composer uses the Gmail account the saved choice names', async () => {
  saved = { kind: 'source', source: 'gmail', accountId: 'G2' };
  await mount('/inbox/compose');
  expect(host.querySelector('[data-testid="inbox-list-title-line"] a[aria-label="New message"]')).toBeNull();
  await settle();
  // The page writes the saved choice into its address, as every Inbox address does.
  expect(where()).toBe('/inbox/compose?source=gmail&account=G2');
  expect(opens).toEqual([{ kind: 'new', accountId: 'G2' }]);
  expect(composer()?.getAttribute('aria-label')).toBe('New message');
  // A New message starts in To.
  expect(document.activeElement?.getAttribute('name')).toBe('to');
  // The composer is the reader pane's: the list stays beside it.
  expect(composer()?.closest('.brief-inbox__reader-pane')).not.toBeNull();
  expect(host.querySelector('[data-inbox-record="one"]')).not.toBeNull();
});

test('a private Drafts address resumes its logical composer without reading a source record', async () => {
  await mount('/inbox/compose?resume=private-1');
  expect(opens).toEqual([{ kind: 'resume', composeId: 'private-1' }]);
  expect(inspect).not.toHaveBeenCalled();
  expect(composer()).not.toBeNull();
  expect(JSON.stringify(visitWrites.values)).not.toContain('Private words');
});

test('New message opens on the first account allowed to send when the choice names none, or one that cannot send', async () => {
  await mount('/inbox/compose');
  expect(opens).toEqual([{ kind: 'new', accountId: 'G1' }]);
  act(() => root.unmount());
  root = createRoot(host);
  opens = [];
  saved = { kind: 'source', source: 'gmail', accountId: 'G2' };
  sendable = [{ accountId: 'G1', address: 'one@example.com', provider: 'gmail' }];
  await mount('/inbox/compose');
  expect(opens).toEqual([{ kind: 'new', accountId: 'G1' }]);
});

test('New message respects the saved provider without an account regardless of account ordering', async () => {
  saved = { kind: 'source', source: 'gmail', accountId: null };
  summaries.unshift(summary('apple-mail', 'A1', 'apple@example.com'));
  sendable.unshift({ accountId: 'A1', address: 'apple@example.com', provider: 'apple-mail' });
  await mount('/inbox/compose');
  expect(opens).toEqual([{ kind: 'new', accountId: 'G1' }]);
});

// Value: protects=R56, a New message on an account not allowed to send asks for the grant naming that account
// instead of a dead-end reason; fails_when=the pane passes no account, or picks another; why_new=6.4 acceptance (R56)
test('with no account allowed to send, New message opens on the chosen account and asks for its grant', async () => {
  saved = { kind: 'source', source: 'gmail', accountId: 'G2' };
  sendable = [];
  refuse = true;
  // A custom label: the dialog names the account by its address (R57c).
  summaries = [
    summary('gmail', 'G1', 'one@example.com'),
    { ...summary('gmail', 'G2', 'Work mail'), address: 'two@example.com' },
  ];
  await mount('/inbox/compose');
  expect(opens).toEqual([{ kind: 'new', accountId: 'G2' }]);
  expect(dialog()?.textContent).toContain('Sending from Brief needs permission for two@example.com.');
  // Cancel: no composer opened, nothing written, and the pane returns to the list.
  await act(async () => button('Cancel').click());
  await settle();
  expect(composer()).toBeNull();
  // The list's address names its mode: Prioritized, the default on All (polish-inbox-and-brief-navigation).
  expect(where()).toBe('/inbox?source=gmail&account=G2&mode=prioritized');
});

async function chooseSource(label: string): Promise<void> {
  const trigger = host.querySelector<HTMLButtonElement>('[data-testid="inbox-sources"]')!;
  await act(async () => trigger.click());
  const option = [
    ...document.body.querySelectorAll<HTMLButtonElement>(
      '.inbox-sources__scopes button, .inbox-sources__providers button',
    ),
  ].find((item) => item.querySelector('.inbox-sources__label')?.firstChild?.textContent === label)!;
  await act(async () => option.click());
}

// Value: protects=the composer keeps its target and its address while the list beside it changes source;
// fails_when=a choice drops `draft` (the composer remounts as a New message) or re-picks New message's From;
// why_new=6.4 (the composer shares the page with the list)
test.each([
  ['/inbox/compose', { kind: 'new', accountId: 'G1' }],
  ['/inbox/compose?draft=r1', { kind: 'draft', recordId: 'r1' }],
])('a source choice made while composing at %s changes the list, not the composer', async (route, target) => {
  await mount(route);
  expect(opens).toEqual([target]);
  await chooseSource('Email only');
  expect(where()).toContain('only=email');
  expect(where()?.startsWith('/inbox/compose')).toBe(true);
  if (route.includes('draft=')) expect(where()).toContain('draft=r1');
  expect(opens).toEqual([target]);
  expect(closes).toEqual([]);
  expect(composer()).not.toBeNull();
});

test('/inbox/compose?draft=<recordId> opens Edit draft on that record', async () => {
  await mount('/inbox/compose?draft=r1');
  expect(inspect).toHaveBeenCalledWith('r1');
  expect(opens).toEqual([{ kind: 'draft', recordId: 'r1' }]);
  expect(composer()?.getAttribute('aria-label')).toBe('Edit draft');
  expect(host.querySelector<HTMLInputElement>('input[name="subject"]')?.value).toBe('Plans');
});

// Value: protects=R56 for Edit draft: a refused open names the draft's own account in the grant dialog;
// fails_when=the pane opens the draft without its account; why_new=6.4 acceptance (R56)
test('Edit draft on an account not allowed to send asks for the grant naming the draft account', async () => {
  sendable = [];
  refuse = true;
  // A custom label: the dialog names the account by its address (R57c).
  inspect.mockImplementation(async (recordId: string) => ({
    id: recordId,
    source: 'gmail',
    accountId: 'G2',
    accountLabel: 'Work mail',
    accountAddress: 'two@example.com',
  }));
  await mount('/inbox/compose?draft=r1');
  expect(opens).toEqual([{ kind: 'draft', recordId: 'r1' }]);
  expect(dialog()?.textContent).toContain('Sending from Brief needs permission for two@example.com.');
});

// Value: protects=R63, Edit draft on a draft Gmail no longer has says so and opens nothing (no composer fields, no
// Keep as new draft: the user typed nothing); fails_when=a composer opens on a draft that is gone, or the failure
// reads as something else; why_new=final fix wave D4; seam=composeOpen draft-gone
test('D4: Edit draft on a draft already gone says so and opens nothing', async () => {
  const save = vi.fn();
  setBriefForTests({
    ...brief(),
    composeSave: save,
    composeOpen: async (target: ComposeTarget) => {
      opens.push(target);
      throw new Error("Error invoking remote method 'brief:composeOpen': Error: draft-gone");
    },
  });
  await mount('/inbox/compose?draft=r1');
  expect(opens).toEqual([{ kind: 'draft', recordId: 'r1' }]);
  expect(composer()?.textContent).toContain('This draft is no longer available at the provider.');
  expect(composer()?.querySelector('textarea, input')).toBeNull();
  expect(button('Keep as new draft')).toBeUndefined();
  expect(save).not.toHaveBeenCalled();
});

test('choosing a list row from the composer opens the reader, and Back returns to the composer', async () => {
  await mount('/inbox/compose?draft=r1');
  const subject = host.querySelector<HTMLInputElement>('input[name="subject"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(subject, 'Plans for Thursday');
    subject.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLElement>('[data-inbox-record="one"]')!.click());
  await settle();
  expect(where()).toMatch(/^\/inbox\?/);
  expect(where()).not.toContain('draft=');
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('one');
  expect(composer()).toBeNull();
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('Edit draft');
  await act(async () => button('Destination Back').click());
  await settle();
  expect(where()).toBe('/inbox/compose?draft=r1');
  expect(opens.at(-1)).toEqual({ kind: 'draft', recordId: 'r1' });
  expect(composer()?.getAttribute('aria-label')).toBe('Edit draft');
  // The visits kept nothing of the message: no fields, no typed text.
  const written = JSON.stringify(visitWrites.values);
  expect(written).not.toMatch(/"(markdown|subject|to|cc|bcc)"/);
  expect(written).not.toContain('Plans for Thursday');
});

// Value: protects=Unread or Starred turned on from the composer opens that view as a new entry, as choosing a row
// does, and Back returns to the composer on the same draft; the address carries no compose parameter outside the
// compose route (final review Minor 4, ruling: the composer route holds All's list only); fails_when=the toggle drops
// the composer's visit or a compose parameter leaks into the view address; why_new=unify-inbox-stars final fix wave
test('Unread from the composer opens the Unread view, and Back returns to the composer on its draft', async () => {
  await mount('/inbox/compose?draft=r1');
  expect(composer()?.getAttribute('aria-label')).toBe('Edit draft');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-filter-unread"]')!.click());
  await settle();
  expect(where()).toMatch(/^\/inbox\/unread/);
  expect(where()).not.toMatch(/draft=|resume=/);
  expect(composer()).toBeNull();
  await act(async () => button('Destination Back').click());
  await settle();
  expect(where()).toBe('/inbox/compose?draft=r1');
  expect(opens.at(-1)).toEqual({ kind: 'draft', recordId: 'r1' });
  expect(composer()?.getAttribute('aria-label')).toBe('Edit draft');
});

const listHeading = (): Element | null => host.querySelector('[data-testid="inbox-list-head"] h1');

test('Close in the composer returns to the Inbox list and focuses its heading', async () => {
  await mount('/inbox/compose');
  await act(async () => button('Close').click());
  await settle();
  expect(closes).toEqual(['c1']);
  expect(where()).toBe('/inbox?mode=prioritized');
  expect(composer()).toBeNull();
  expect(listHeading()).not.toBeNull();
  expect(document.activeElement).toBe(listHeading());
});

// Value: protects=Close back to another Inbox view (a fresh page) leaves focus on that view's list heading, not the
// body; fails_when=the returning page takes no focus; why_new=task 6.4 fix round 1 (Minor 2)
test('Close returns to the Inbox view the composer opened from and focuses that list heading', async () => {
  await mount('/inbox/starred');
  await act(async () => button('Compose here').click());
  await settle();
  expect(composer()?.getAttribute('aria-label')).toBe('New message');
  await act(async () => button('Close').click());
  await settle();
  expect(where()).toBe('/inbox/starred');
  expect(composer()).toBeNull();
  expect(listHeading()).not.toBeNull();
  expect(document.activeElement).toBe(listHeading());
});

// Value: protects=New message chosen while a New message is open focuses that message, neither starting a second
// nor ending the first; fails_when=a second session opens, the first closes, or a new visit is added;
// why_new=task 6.4 fix round 1 (Minor 1)
test('the compose registry focuses the open legacy composer', async () => {
  await mount('/inbox/compose');
  const before = where();
  (document.activeElement as HTMLElement | null)?.blur();
  await act(async () => {
    expect(focusNewComposer()).toBe(true);
  });
  await settle();
  expect(opens).toEqual([{ kind: 'new', accountId: 'G1' }]);
  expect(closes).toEqual([]);
  expect(where()).toBe(before);
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('');
  expect(composer()?.contains(document.activeElement)).toBe(true);
});

// Value: protects=a draft whose record id is `new` opens as that draft, never as New message; fails_when=the pane
// or screen key collides with New message's; why_new=task 6.4 fix round 1 (Minor 3)
test('a draft whose record id is "new" opens Edit draft on it, also from an open New message', async () => {
  await mount('/inbox/compose');
  expect(opens).toEqual([{ kind: 'new', accountId: 'G1' }]);
  await act(async () => button('Edit draft new').click());
  await settle();
  expect(opens.at(-1)).toEqual({ kind: 'draft', recordId: 'new' });
  expect(composer()?.getAttribute('aria-label')).toBe('Edit draft');
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).toBe('New message');
});

test('with no Gmail account in the Inbox the compose address opens the Inbox', async () => {
  summaries = [summary('imessage', 'I1')];
  inboxFilterCounts.accept([]);
  sendable = [];
  await mount('/inbox/compose');
  expect(opens).toEqual([]);
  expect(where()).toBe('/inbox');
  expect(host.querySelector('a[href="/inbox/compose"]')).toBeNull();
});

const outboxPage = (rows: unknown[]) => ({ rows, total: rows.length, next: null });
const gmailDraftRow = {
  id: 'record:g1',
  kind: 'mail-draft',
  source: 'gmail',
  accountId: 'G2',
  recordId: 'g1',
  draftId: null,
  to: 'ana@example.com',
  subject: 'Plans',
  excerpt: 'See you',
  timestamp: 3,
  conversation: { source: 'gmail', accountId: 'G2', identity: { kind: 'native', id: 't1' } },
};
const localDraftRow = {
  id: 'draft:d1',
  kind: 'local-draft',
  source: 'slack',
  accountId: 'S',
  recordId: null,
  draftId: 'd1',
  to: '#general',
  subject: null,
  excerpt: 'Hi',
  timestamp: 4,
  conversation: null,
};
const outboxRow = (id: string): HTMLElement => host.querySelector<HTMLElement>(`[data-row-id="${id}"] button`)!;
function withDrafts(): void {
  Object.assign(brief(), {
    inboxDrafts: vi.fn(async () => outboxPage([localDraftRow, gmailDraftRow])),
    inboxSent: vi.fn(async () => outboxPage([])),
    resolveInboxConversationTarget: async (request: InboxTargetRequest) => ({
      scope: request.scope,
      recordId: request.recordId,
      conversation: request.conversation!,
      key: 't1',
      qualifying: true,
      latestId: request.recordId,
      previousId: null,
      nextId: null,
      messageCount: 1,
    }),
  });
}

// Value: protects=gmail-compose "Editing Gmail drafts" from Inbox › Drafts, and R46 (a Chat local-draft composer and
// a Gmail composer are never mounted together there); fails_when=Edit draft opens another target, leaves the local
// draft editor or the reader mounted beside the composer, or Close loses the Drafts reader; why_new=task 6.5
test('Edit draft in Inbox › Drafts opens the composer on that draft alone, and Close returns to the Drafts reader', async () => {
  withDrafts();
  await mount('/inbox/drafts');
  await act(async () => outboxRow('draft:d1').click());
  await settle();
  expect(host.querySelector('[data-testid="inbox-local-draft"]')?.textContent).toBe('d1');
  await act(async () => outboxRow('record:g1').click());
  await settle();
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('g1');
  expect(host.querySelector('[data-testid="inbox-local-draft"]')).toBeNull();
  const readerAddress = where();
  expect(readerAddress).toMatch(/^\/inbox\/drafts\?.*record=g1/);
  await act(async () => button('Edit draft').click());
  await settle();
  expect(where()).toBe('/inbox/compose?draft=g1');
  expect(inspect).toHaveBeenCalledWith('g1');
  expect(opens).toEqual([{ kind: 'draft', recordId: 'g1' }]);
  expect(composer()?.getAttribute('aria-label')).toBe('Edit draft');
  expect(host.querySelectorAll('.mail-composer')).toHaveLength(1);
  // The composer is the pane's only content: no local draft editor and no reader beside it.
  expect(host.querySelector('[data-testid="inbox-local-draft"]')).toBeNull();
  expect(host.querySelector('[data-testid="reader-detail"]')).toBeNull();
  expect(host.querySelector('[data-testid="back-label"]')?.textContent).not.toBe('');
  await act(async () => button('Close').click());
  await settle();
  expect(closes).toEqual(['c1']);
  expect(where()).toBe(readerAddress);
  expect(composer()).toBeNull();
  expect(host.querySelector('[data-testid="reader-detail"]')?.textContent).toBe('g1');
});

test('a private mail Drafts row resumes its logical composer without marking a record read', async () => {
  withDrafts();
  const privateRow = {
    id: 'email-draft:private-1',
    kind: 'email-draft',
    source: 'apple-mail',
    accountId: 'A1',
    recordId: null,
    draftId: 'private-1',
    to: 'ana@example.com',
    subject: 'Plans',
    excerpt: 'Private words',
    timestamp: 5,
    conversation: null,
  };
  Object.assign(brief(), { inboxDrafts: vi.fn(async () => outboxPage([privateRow])) });
  await mount('/inbox/drafts');
  await act(async () => outboxRow('email-draft:private-1').click());
  await settle();
  expect(where()).toBe('/inbox/compose?resume=private-1');
  expect(opens).toEqual([{ kind: 'resume', composeId: 'private-1' }]);
  expect(inspect).not.toHaveBeenCalled();
  expect(composer()).not.toBeNull();
  expect(JSON.stringify(visitWrites.values)).not.toContain('Private words');
});

// Value: protects=R41 through Edit draft: a draft another open composer already holds is focused there, never opened
// twice; fails_when=the pane shows a second composer on the live session or ends it; why_new=task 6.5
test('Edit draft of a draft another open composer holds focuses that composer instead', async () => {
  withDrafts();
  const focus = vi.fn();
  const holder: ComposerHandle = {
    focus,
    composeId: () => 'c-live',
    close: async () => 'closed',
    abandon: () => {},
  };
  // An open composer on the same Gmail draft, reached under another key (the main side returns its session).
  const release = claimComposer('resume:c-live', holder);
  expect(release).not.toBe(false);
  const open = brief().composeOpen;
  Object.assign(brief(), {
    composeOpen: async (target: ComposeTarget) => ({ ...(await open(target)), composeId: 'c-live', reused: true }),
  });
  try {
    await mount('/inbox/drafts');
    await act(async () => outboxRow('record:g1').click());
    await settle();
    await act(async () => button('Edit draft').click());
    await settle();
    expect(opens).toEqual([{ kind: 'draft', recordId: 'g1' }]);
    expect(focus).toHaveBeenCalled();
    expect(composer()).toBeNull();
    expect(closes).toEqual([]);
    // The yielding pane leaves the composer's address for the Drafts reader it came from.
    expect(where()).toMatch(/^\/inbox\/drafts\?.*record=g1/);
  } finally {
    if (release) release();
  }
});
