// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Route, RouterProvider, Routes } from 'react-router-dom';
import { registerLocalDraft } from '../lib/composeRegistry';
import { registerSettingsGuard } from '../lib/settingsLeave';
import { AppShell } from './AppShell.js';
import { brief, setBriefForTests } from '../lib/brief.js';
import { inboxFilterCounts } from '../lib/useInboxFilterCounts.js';
import { InboxPage } from '../pages/InboxPage.js';
import { setNavigationCollapsed, resetNavigationLayoutForTests } from '../lib/navigationLayout.js';
import { resetDockWidthForTests } from '../lib/assistantDockWidth.js';
import { resetPeopleReviewCountForTest } from '../lib/usePeopleReviewCount.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let router: ReturnType<typeof createMemoryRouter> | undefined;
const NativeRequest = Request;
let compact = false;
const listChats = vi.fn(async () => ({ rows: [], nextCursor: null }));
const search = vi.fn(async () => ({ contacts: [], content: [], contentStatus: 'ok' }));
const ask = vi.fn();

/** `inbox` mounts the real Inbox page on its routes, for the focus a sidebar visit leaves there. */
async function mount(path = '/', inbox = false): Promise<void> {
  const routes = inbox
    ? ['/', '/content', '/contacts', '/ask', '/settings', '/search', '/chat/conversation/:source/:id']
    : [
        '/',
        '/content',
        '/contacts',
        '/ask',
        '/ask/saved-chat',
        '/knowledge',
        '/settings',
        '/search',
        '/chat/conversation/:source/:id',
        '/inbox',
        '/inbox/threads',
      ];
  await act(async () => {
    router = createMemoryRouter(
      [
        {
          path: '*',
          element: React.createElement(
            AppShell,
            null,
            React.createElement(
              Routes,
              null,
              ...routes.map((route) =>
                React.createElement(Route, {
                  key: route,
                  path: route,
                  element: React.createElement(
                    'main',
                    { className: 'page' },
                    `${route === '/' ? 'Priorities' : route.startsWith('/chat/conversation/') ? 'Chat conversation' : route.slice(1).replace(/^./, (letter) => letter.toUpperCase())} route`,
                  ),
                }),
              ),
              ...(inbox
                ? ['/inbox', '/inbox/:view'].map((route) =>
                    React.createElement(Route, { key: route, path: route, element: React.createElement(InboxPage) }),
                  )
                : []),
            ),
          ),
        },
      ],
      { initialEntries: [path] },
    );
    root.render(React.createElement(RouterProvider, { router }));
    await Promise.resolve();
  });
}

function matchMedia(): MediaQueryList {
  return {
    matches: compact,
    media: '(max-width: 1100px)',
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  };
}

beforeEach(() => {
  // A data router (as the app's): jsdom's AbortSignal is another realm than Node's Request. No loaders run here.
  vi.stubGlobal(
    'Request',
    class extends NativeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        const { signal: _signal, ...options } = init ?? {};
        super(input, options);
      }
    },
  );
  compact = false;
  // A jsdom run may have no localStorage (Node's own experimental one shadows it); the layout then keeps its
  // choices for the window only, and the reset above clears those.
  try {
    window.localStorage?.removeItem('brief.navigation.collapsed');
    window.localStorage?.removeItem('brief.navigation.peopleOpen');
  } catch {
    /* Storage is unavailable: nothing is stored. */
  }
  resetNavigationLayoutForTests();
  resetDockWidthForTests();
  // These shell fixtures exercise the explicitly expanded desktop navigation.
  setNavigationCollapsed(false);
  resetPeopleReviewCountForTest();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  listChats.mockClear();
  search.mockClear();
  ask.mockClear();
  inboxFilterCounts.clear();
  setBriefForTests({
    listChats,
    chatNavigation: async () => ({
      mode: 'brief',
      sources: ['slack', 'whatsapp', 'imessage'],
      accountIds: [],
      hiddenAccountIds: [],
    }),
    setChatNavigation: async (state: unknown) => state,
    onChatCatalogChanged: () => () => {},
    onChatLocalChanged: () => () => undefined,
    onSourceDataChanged: () => () => undefined,
    onComposeStatus: () => () => undefined,
    onComposeQuit: () => () => undefined,
    onConnectorStatusChanged: () => () => undefined,
    inboxNavigation: async () => ({ choice: { kind: 'all' }, filtersShown: true }),
    setInboxNavigation: async (state: unknown) => state,
    onInboxLocalChanged: () => () => undefined,
    inspectionSummaries: async () => [],
    inboxFilterCounts: async () => [],
    listConnectorStatus: async () => [],
    chatReadJobs: async () => [],
    chatRecentDirects: async () => [],
    chatConversations: async () => ({ items: [], nextCursor: null, total: 0 }),
    chatFavorites: async () => ({ items: [], nextCursor: null, total: 0 }),
    chatThreads: async () => ({ items: [], nextCursor: null, total: 0 }),
    onChatState: () => () => {},
    onChatDelta: () => () => {},
    onChatTool: () => () => {},
    onChatsChanged: () => () => undefined,
    onSourceEvidencePurged: () => () => undefined,
    search,
    ask,
  });
  Object.assign(window, { matchMedia });
});

afterEach(() => {
  act(() => root.unmount());
  router?.dispose();
  router = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

describe('AppShell', () => {
  it('respects a settings veto before asking the editor to save on a sidebar move', async () => {
    await mount('/settings');
    const veto = vi.fn(async () => false);
    const flush = vi.fn(async () => true);
    const remove = registerLocalDraft({ blocks: () => true, flush });
    const clear = registerSettingsGuard(veto);
    try {
      const link = container.querySelector<HTMLAnchorElement>('a[href="/inbox"]')!;
      await act(async () => link.click());
      expect(veto).toHaveBeenCalledOnce();
      expect(flush).not.toHaveBeenCalled();
      expect(router!.state.location.pathname).toBe('/settings');
    } finally {
      clear();
      remove();
    }
  });
  it.each([
    ['/settings/google', 1040, true],
    ['/settings/google', 1039, false],
    ['/settings/general', 1040, false],
  ] as const)('chooses desktop navigation on %s at %i px: %s', async (route, width, desktop) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    setNavigationCollapsed(true);
    await mount(route);
    expect(container.querySelector('aside.sidebar[data-collapsed]') !== null).toBe(desktop);
  });
  it('puts Knowledge directly above People in the shared desktop navigation', async () => {
    await mount('/content');
    const links = [...container.querySelectorAll('aside.sidebar .sidebar__nav a')];
    const people = links.findIndex((link) => link.getAttribute('href') === '/contacts');
    expect(people).toBeGreaterThan(0);
    expect(links[people - 1]?.getAttribute('href')).toBe('/knowledge');
    expect(links[people - 1]?.textContent).toContain('Knowledge');
  });

  // Value: protects=Back and Forward live in the app bar only, one pair on every shared-shell route
  // (app-navigation-history "Shared app-bar controls name the available screens"); fails_when=the sidebar header or
  // the compact sheet shows a second pair; why_new=add-collapsible-left-navigation 2.2
  it.each(['/', '/search', '/ask', '/ask/saved-chat'])('keeps shared history in the app bar on %s', async (path) => {
    await mount(path);
    expect(container.querySelector('main')).not.toBeNull();
    expect(container.querySelectorAll('[data-testid="navigation-history"]')).toHaveLength(1);
    expect(container.querySelector('.top-bar [data-testid="navigation-history"]')).not.toBeNull();
    expect(container.querySelector('aside.sidebar [data-testid="navigation-history"]')).toBeNull();
    expect(container.querySelector('.top-bar')?.nextElementSibling?.classList.contains('shell__workspace')).toBe(true);
  });

  it('shows no history chevrons in the compact navigation sheet', async () => {
    compact = true;
    await mount('/');
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="shell-nav-toggle"]')!.click();
      await Promise.resolve();
    });
    const sheet = document.querySelector('[data-testid="shell-sidebar"]')!;
    expect(sheet.getAttribute('data-open')).toBe('true');
    expect(sheet.querySelector('[data-testid="navigation-history"]')).toBeNull();
    expect(container.querySelectorAll('.top-bar [data-testid="navigation-history"]')).toHaveLength(1);
  });

  it('shows the unread Inbox count for the Inbox source choice on Inbox, with no view links in the sidebar', async () => {
    const counts = (source: 'gmail' | 'slack', accountId: string, unread: number) => ({
      source,
      accountId,
      all: 10,
      unread,
      threadsWithNewReplies: 0,
      starred: 0,
      drafts: 0,
      sent: 0,
    });
    // Email only: the Slack workspace's unread messages are not Inbox's count under that choice.
    Object.assign(brief(), {
      inboxNavigation: async () => ({ choice: { kind: 'group', group: 'email' }, filtersShown: false }),
      inboxFilterCounts: async () => [counts('gmail', 'G', 5), counts('slack', 'S', 4)],
    });
    await mount('/content');
    for (let i = 0; i < 4; i++) await act(async () => {});
    const sidebar = container.querySelector('aside.sidebar')!;
    const inbox = sidebar.querySelector('a[href="/inbox"]')!;
    expect(inbox.querySelector('[data-testid="sidebar-inbox-unread"]')?.textContent).toBe('5, 5 unread');
    expect(inbox.querySelector('[aria-hidden="true"]:not(.brief-icon)')?.textContent).toBe('5');
    // The views open from the View selector in the Inbox toolbar (compact-inbox-density-and-controls D2).
    expect(sidebar.querySelector('a[href="/inbox/unread"]')).toBeNull();
    expect(sidebar.querySelector('button.sidebar__disclosure')).toBeNull();
    expect(container.querySelector('main')?.textContent).toBe('Content route');
  });

  it("shows no Inbox count until the saved source choice loads, then that choice's own count", async () => {
    const row = (source: 'gmail' | 'slack', accountId: string, unread: number) => ({
      source,
      accountId,
      all: 10,
      unread,
      threadsWithNewReplies: 0,
      starred: 0,
      drafts: 0,
      sent: 0,
    });
    let answer!: (state: unknown) => void;
    Object.assign(brief(), {
      // The counts answer first; the saved choice (Email only) answers later.
      inboxNavigation: () => new Promise((resolve) => (answer = resolve)),
      inboxFilterCounts: async () => [row('gmail', 'G', 5), row('slack', 'S', 4)],
    });
    await mount('/content');
    for (let i = 0; i < 4; i++) await act(async () => {});
    const sidebar = container.querySelector('aside.sidebar')!;
    // Not the All-sources 9 the provider holds before its read lands.
    expect(sidebar.querySelector('.sidebar__count')).toBeNull();
    await act(async () => answer({ choice: { kind: 'group', group: 'email' }, filtersShown: false }));
    for (let i = 0; i < 2; i++) await act(async () => {});
    expect(sidebar.querySelector('a[href="/inbox"] [data-testid="sidebar-inbox-unread"]')?.textContent).toBe(
      '5, 5 unread',
    );
  });

  it('keeps the wordmark, the context row and Settings outside the one region that scrolls at short heights', async () => {
    await mount('/content');
    const sidebar = container.querySelector('aside.sidebar')!;
    const region = sidebar.querySelector(':scope > .sidebar__scroll')!;
    // At short heights (chat.css) this region scrolls as one; above them only its lower rail scrolls.
    expect([...sidebar.children].map((el) => el.className.split(' ')[0])).toEqual([
      'sidebar__header',
      'sidebar__scroll',
      'chat-rail-footer',
    ]);
    // The footer is one row: Collapse navigation, the accounts mode menu, then Settings as its gear.
    const footer = sidebar.querySelector(':scope > .chat-rail-footer')!;
    expect(footer.children).toHaveLength(3);
    expect(footer.children[0]!.getAttribute('aria-label')).toBe('Collapse navigation');
    expect(footer.children[1]!.classList.contains('sidebar__context')).toBe(true);
    expect(footer.children[2]!.classList.contains('sidebar__settings-nav')).toBe(true);
    // The wordmark opens Priorities.
    expect(sidebar.querySelector('.sidebar__header a.sidebar__brand')?.getAttribute('href')).toBe('/');
    const mode = footer.querySelector('button.sidebar__context')!;
    expect(mode.getAttribute('aria-label')).toBe('Accounts: All accounts');
    expect(mode.getAttribute('aria-haspopup')).toBe('menu');
    expect(mode.querySelector('.sidebar__context-name')?.textContent).toBe('All accounts');
    const settings = footer.querySelector('a[href="/settings"]')!;
    expect(settings.getAttribute('aria-label')).toBe('Settings');
    expect(settings.querySelector(':scope > :not(.brief-icon)')).toBeNull();
    expect(region.querySelector('.sidebar__nav .sidebar__inbox')).not.toBeNull();
    expect(region.querySelector('.chat-mode-tabs')).toBeNull();
    expect(region.querySelector('.chat-rail-body')).not.toBeNull();
  });

  it('preserves current navigation and keeps Command-K on local Search', async () => {
    await mount('/content');
    expect(container.querySelector('main')?.textContent).toBe('Content route');
    expect(container.querySelectorAll('[data-testid="chats-column"]')).toHaveLength(0);
    const sidebar = container.querySelector('aside.sidebar')!;
    expect(sidebar.querySelector('a[href="/apple-contacts"]')).toBeNull();
    expect(sidebar.querySelector('a[href="/google-contacts"]')).toBeNull();
    expect(sidebar.querySelector('a[href="/contacts"]')?.textContent).toBe('personPeople');
    // Debug is a development surface reached from Settings › Search, not the sidebar (polish-manuscript-red-screens).
    expect(sidebar.querySelector('a[href="/__debug"]')).toBeNull();
    // The version is in Settings › General, not the sidebar.
    expect(sidebar.querySelector('.sidebar__version')).toBeNull();
    expect(sidebar.querySelector('a[href="/inbox"]')).not.toBeNull();
    expect(sidebar.querySelector('a[href="/"]')?.textContent).toBe('Brief');
    expect(sidebar.querySelector('a[href="/ask"]')).toBeNull();
    expect(sidebar.querySelector('.sidebar__nav')?.textContent).toContain('Priorities');
    expect(sidebar.textContent).not.toContain('Topics');
    expect(sidebar.querySelector('a[href="/settings"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    });
    expect(document.activeElement).toBe(container.querySelector('.search-bar__input'));
    expect(search).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();

    act(() => {
      sidebar.querySelector<HTMLAnchorElement>('a[href="/contacts"]')!.click();
    });
    expect(container.querySelector('main')?.textContent).toBe('Contacts route');
    expect(ask).not.toHaveBeenCalled();
  });

  // Value: protects=the navigation names the home destination Priorities and marks it current on the home route only
  // (app-navigation-history "The home destination is the Priorities page"); fails_when=the entry still says Today, or
  // it stays current on other pages; why_new=add-inbox-priorities 5.1
  it('shows a Priorities entry, selected at the home route only', async () => {
    await mount('/');
    expect(container.querySelector('main')?.textContent).toBe('Priorities route');
    const entry = (): HTMLAnchorElement =>
      container.querySelector<HTMLAnchorElement>('.sidebar__nav a.sidebar__link[href="/"]')!;
    expect(entry().textContent).toBe('grid_viewPriorities');
    expect(entry().getAttribute('aria-current')).toBe('page');
    expect(container.querySelector('.sidebar__nav')?.textContent).not.toContain('Today');
    act(() => entry().closest('aside')!.querySelector<HTMLAnchorElement>('a[href="/contacts"]')!.click());
    expect(container.querySelector('main')?.textContent).toBe('Contacts route');
    expect(entry().getAttribute('aria-current')).toBeNull();
  });

  it('keeps one URL-backed top-bar search field on /search', async () => {
    await mount('/search?q=anna');
    expect(container.querySelector('main')?.textContent).toBe('Search route');
    expect(container.querySelectorAll('.top-bar .search-bar__input')).toHaveLength(1);
    expect(container.querySelector<HTMLInputElement>('.top-bar .search-bar__input')?.value).toBe('anna');
  });

  // messaging-polish D7: every New message entry opens the frame with Drafts, also from a draft's own address.
  it('New message opens the New message frame from a draft', async () => {
    await mount('/chat/draft/wa-draft');
    const compose = container.querySelector<HTMLAnchorElement>('aside.sidebar .sidebar__compose a')!;
    expect(`${compose.pathname}${compose.search}`).toBe('/chat/new?compose=message');
    await act(async () => compose.click());
    expect(`${router!.state.location.pathname}${router!.state.location.search}`).toBe('/chat/new?compose=message');
  });

  it('opens Assistant beside the same messaging rail regardless of saved sidebar mode', async () => {
    const setChatNavigation = vi.fn(async (state: unknown) => state);
    Object.assign(brief(), { setChatNavigation });
    await mount('/content');
    const sidebar = container.querySelector('aside.sidebar')!;
    const links = [...sidebar.querySelectorAll<HTMLAnchorElement>('.sidebar__nav a')];
    expect(links.map((link) => link.pathname)).toEqual(['/', '/inbox', '/knowledge', '/contacts']);
    // New message is the first entry, above Priorities; the rail under the rule starts with Favorites.
    const compose = sidebar.querySelector('.sidebar__compose a')!;
    expect(compose.textContent).toContain('New message');
    expect(compose.compareDocumentPosition(links[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const rail = sidebar.querySelector('.chat-rail-body');
    expect(rail?.textContent).not.toContain('New message');
    expect(container.querySelector('main')?.textContent).toBe('Content route');
    await act(async () => container.querySelector<HTMLButtonElement>('.assistant-launch')!.click());
    expect(container.querySelector('main')?.textContent).toBe('Content route');
    expect(container.querySelector('#assistant-dock')?.hasAttribute('hidden')).toBe(false);
    expect(sidebar.querySelector('.chat-rail-body')).toBe(rail);
    expect(setChatNavigation).not.toHaveBeenCalled();
  });

  // Value: protects=the dock's left border is a named separator that reports its width and resizes by keyboard, and the
  // dock and its top-bar header read one width (assistant-dock "The dock width is adjustable"); fails_when=the handle
  // has no name or values, a key moves the wrong way or past a limit, or a double-click does not restore 336;
  // why_new=refine-dock-citations-and-inbox-controls 4.3
  it('resizes the Assistant dock from its left border by keyboard and resets it on a double-click', async () => {
    await mount('/content');
    await act(async () => container.querySelector<HTMLButtonElement>('.assistant-launch')!.click());
    const handle = container.querySelector<HTMLElement>('#assistant-dock [role="separator"]')!;
    const shown = () => [
      handle.getAttribute('aria-valuenow'),
      container.querySelector<HTMLElement>('.shell__main')!.style.getPropertyValue('--assistant-dock-width'),
    ];
    expect(handle.getAttribute('aria-label')).toBe('Resize Assistant');
    expect(handle.getAttribute('aria-orientation')).toBe('vertical');
    expect(handle.tabIndex).toBe(0);
    expect([handle.getAttribute('aria-valuemin'), handle.getAttribute('aria-valuemax')]).toEqual(['300', '720']);
    expect(shown()).toEqual(['336', '336px']);
    const key = (name: string) =>
      act(async () => handle.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));
    // Left widens (the border moves left), Right narrows.
    await key('ArrowLeft');
    await key('ArrowLeft');
    expect(shown()).toEqual(['368', '368px']);
    await key('ArrowRight');
    expect(shown()).toEqual(['352', '352px']);
    await key('Home');
    expect(shown()).toEqual(['300', '300px']);
    await key('ArrowRight');
    expect(shown()).toEqual(['300', '300px']);
    await key('End');
    expect(shown()).toEqual(['720', '720px']);
    await act(async () => handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
    expect(shown()).toEqual(['336', '336px']);
    // The arrow keys resize only: the dock stays open and the address is the same.
    expect(container.querySelector('#assistant-dock')?.hasAttribute('hidden')).toBe(false);
    expect(container.querySelector('main')?.textContent).toBe('Content route');
  });

  // Value: protects=closing Assistant returns focus to its button in the same step and never in a later frame;
  // fails_when=focus moves to the button after the user went to a field, so typed text is lost (email-compose spec).
  it('returns focus to the Assistant button when the dock closes and takes none later', async () => {
    await mount('/content');
    await act(async () => container.querySelector<HTMLButtonElement>('.assistant-launch')!.click());
    await act(async () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Collapse Assistant"]')!.click(),
    );
    expect(document.activeElement).toBe(container.querySelector('.assistant-launch'));
    // The user goes to a field at once.
    const field = document.createElement('input');
    document.body.appendChild(field);
    field.focus();
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(document.activeElement).toBe(field);
    field.remove();
  });

  it('keeps a follow-up typed while the first question waits for its chat ID', async () => {
    let acknowledge!: (value: { chatId: string }) => void;
    const askSend = vi.fn(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    );
    Object.assign(brief(), {
      askSend,
      getChat: async () => ({
        chat: { id: 'saved', draft: '', headMessageId: 'answer' },
        messages: [],
        items: [],
        toolCalls: [],
      }),
    });
    await mount('/inbox');
    await act(async () => container.querySelector<HTMLButtonElement>('.assistant-launch')!.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    const field = container.querySelector<HTMLTextAreaElement>('.assistant-question textarea')!;
    const enterText = (value: string) => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    act(() => enterText('First question'));
    await act(async () => {
      field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(askSend).toHaveBeenCalledOnce();
    act(() => enterText('Unsent follow-up'));
    await act(async () => acknowledge({ chatId: 'saved' }));
    expect(field.value).toBe('Unsent follow-up');
    expect(askSend).toHaveBeenCalledOnce();
  });

  it('searches saved chats beyond the first 50 and includes Contact-linked chats', async () => {
    const first = Array.from({ length: 50 }, (_, i) => ({
      id: 'chat-' + i,
      title: 'First page ' + i,
      lastActiveAt: 100 - i,
    }));
    const listSaved = vi.fn(async ({ cursor }: { cursor: string | null }) =>
      cursor
        ? { rows: [{ id: 'contact', title: 'Release planning', contactId: 'anna', lastActiveAt: 1 }], nextCursor: null }
        : { rows: first, nextCursor: 'next' },
    );
    Object.assign(brief(), { listChats: listSaved, getChat: async () => null });
    await mount('/inbox');
    await act(async () => container.querySelector<HTMLButtonElement>('.assistant-launch')!.click());
    const tools = container.querySelector('.assistant-dock-tools')!;
    await act(async () => tools.querySelector<HTMLButtonElement>('button')!.click());
    const search = container.querySelector<HTMLInputElement>('.assistant-history-search input')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'release planning');
      search.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 160));
    });
    expect(listSaved).toHaveBeenCalledWith({ cursor: 'next' });
    expect([...container.querySelectorAll('.assistant-history strong')].map((n) => n.textContent)).toEqual([
      'Release planning',
    ]);
  });

  it('recovers a failed history load and shows the empty state after deleting the last saved chat', async () => {
    const rows = [{ id: 'saved-chat', title: 'Weekly recap', lastActiveAt: 1 }];
    const listChats = vi.fn(async () => ({ rows: [...rows], nextCursor: null }));
    const deleteChat = vi.fn(async () => {
      rows.length = 0;
    });
    const confirmDelete = vi.spyOn(window, 'confirm').mockReturnValue(true);
    try {
      Object.assign(brief(), { listChats, deleteChat, getChat: async () => null });
      await mount('/inbox');
      await act(async () => container.querySelector<HTMLButtonElement>('.assistant-launch')!.click());
      listChats.mockRejectedValueOnce(new Error('temporary history error'));
      await act(async () => container.querySelector<HTMLButtonElement>('.assistant-dock-tools button')!.click());
      const history = container.querySelector<HTMLElement>('.assistant-history')!;
      const retry = () => [...history.querySelectorAll('button')].find((b) => b.textContent?.includes('Retry'));
      await vi.waitFor(() => expect(retry()).toBeDefined());
      await act(async () => retry()!.click());
      const remove = () => history.querySelector<HTMLButtonElement>('[aria-label="Delete Weekly recap"]');
      await vi.waitFor(() => expect(remove()).not.toBeNull());
      await act(async () => remove()!.click());
      await vi.waitFor(() => expect(history.textContent).toContain('No saved questions yet.'));
      expect(deleteChat).toHaveBeenCalledWith('saved-chat');
      expect(confirmDelete).toHaveBeenCalledOnce();
    } finally {
      confirmDelete.mockRestore();
    }
  });

  it('requests messaging rows once the saved scope is available', async () => {
    let finishNavigation!: (value: unknown) => void;
    const chatConversations = vi.fn(async () => ({ items: [], total: 0, nextCursor: null }));
    Object.assign(brief(), {
      chatNavigation: () =>
        new Promise((resolve) => {
          finishNavigation = resolve;
        }),
      chatConversations,
    });
    await mount();
    expect(chatConversations).not.toHaveBeenCalled();
    await act(async () =>
      finishNavigation({ mode: 'brief', sources: ['whatsapp'], accountIds: [], hiddenAccountIds: [] }),
    );
    expect(chatConversations).toHaveBeenCalledOnce();
    expect(chatConversations).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { sources: ['whatsapp'], accountIds: [] } }),
    );
  });

  it('opens compact navigation once and restores focus after Escape', async () => {
    compact = true;
    await mount('/');
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="shell-nav-toggle"]')!;
    expect(toggle.classList.contains('brief-ui-button--icon')).toBe(true);
    await act(async () => {
      toggle.click();
      await Promise.resolve();
    });
    const sidebar = document.querySelector('[data-testid="shell-sidebar"]');
    expect(sidebar?.getAttribute('data-open')).toBe('true');
    expect(sidebar?.contains(document.activeElement)).toBe(true);
    expect(sidebar?.querySelector('a[href="/ask"]')).toBeNull();
    expect(sidebar?.querySelector('.sidebar__nav')?.textContent).toContain('Priorities');
    expect(sidebar?.textContent).not.toContain('Topics');
    expect(sidebar?.querySelector('a[href="/inbox"]')).not.toBeNull();
    expect(sidebar?.querySelector('a[href="/contacts"]')).not.toBeNull();
    expect(sidebar?.querySelector('a[href="/content"]')).toBeNull();
    expect(sidebar?.querySelector('a[href="/settings"]')).not.toBeNull();
    expect(sidebar?.querySelector('a[href="/__debug"]')).toBeNull();
    expect(sidebar?.querySelector('.chat-rail-body')).not.toBeNull();
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.querySelector('[data-testid="shell-sidebar"]')).toBeNull();
    expect(document.activeElement).toBe(toggle);
    expect(listChats).not.toHaveBeenCalled();
  });

  // Value: protects=a compact sidebar visit to Inbox closes the sheet and lands focus on the list head, not the menu
  // toggle or the body (inbox-filters "Compact sidebar"); fails_when=AppShell returns focus to the toggle, or the page's
  // focus is lost when the address follows the saved choice; why_new=consolidate-inbox-filters 6.3-6.5, the view
  // links removed by compact-inbox-density-and-controls 1.3; seam=the real Inbox page under the shell
  it.each([['/inbox', 'Inbox']])(
    'closes compact navigation on a sidebar visit to %s and focuses its list head',
    async (href, title) => {
      compact = true;
      Object.assign(brief(), {
        listInboxConversations: async () => ({
          rows: [],
          nextCursor: null,
          generation: 'v1',
          conversationCount: 0,
          messageCount: 0,
        }),
        inboxAccountCounts: async () => [],
        listSourceSyncStatus: async () => [],
      });
      await mount('/', true);
      const toggle = container.querySelector<HTMLButtonElement>('[data-testid="shell-nav-toggle"]')!;
      await act(async () => {
        toggle.click();
        await Promise.resolve();
      });
      for (let i = 0; i < 3; i++) await act(async () => {});
      const sidebar = document.querySelector('[data-testid="shell-sidebar"]')!;
      expect(sidebar.getAttribute('data-open')).toBe('true');
      await act(async () => {
        sidebar.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)!.click();
        await Promise.resolve();
      });
      for (let i = 0; i < 3; i++) await act(async () => {});
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(document.querySelector('[data-testid="shell-sidebar"]')).toBeNull();
      const head = container.querySelector('[data-testid="inbox-list-head"] h1');
      expect(head?.textContent).toBe(title);
      expect(document.activeElement).toBe(head);
    },
  );
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => {});
};
const byTestId = <T extends HTMLElement>(id: string, within: ParentNode = document): T | null =>
  within.querySelector<T>(`[data-testid="${id}"]`);
const favorite = (id: string, label: string, available = true) => ({
  id,
  label,
  available,
  mute: null,
  conversationKind: 'channel',
  target: { kind: 'conversation', conversation: { source: 'slack', accountId: 'T1', conversationId: id } },
});

// Value: protects=People is a link plus a separate expander that holds Favorites and Recent, and the choice is
// remembered (left-navigation-layout "People is an expander that holds Favorites and Recent"); fails_when=the link
// toggles the list, the expander navigates, the count is lost while closed or the list returns after a relaunch;
// why_new=add-collapsible-left-navigation 3.3
describe('People expander', () => {
  it('opens People from the link without changing the list, and toggles the list without changing the page', async () => {
    Object.assign(brief(), { peopleReviewCounts: async () => ({ total: 1 }) });
    await mount('/inbox');
    await flush();
    const sidebar = container.querySelector('aside.sidebar')!;
    const expander = (): HTMLButtonElement => byTestId<HTMLButtonElement>('people-expander', sidebar)!;
    const list = (): HTMLElement | null => byTestId('people-list', sidebar);
    expect(expander().getAttribute('aria-expanded')).toBe('true');
    expect(expander().getAttribute('aria-label')).toBe('Hide favorites and recent');
    expect(expander().getAttribute('aria-controls')).toBe(list()!.id);
    expect(list()!.classList.contains('chat-rail-body')).toBe(true);
    expect(list()!.textContent).toContain('Favorites');
    expect(byTestId('sidebar-people-review', sidebar)?.textContent).toContain('1');
    // The expander and the list follow the People link inside the same navigation.
    const people = sidebar.querySelector<HTMLAnchorElement>('.sidebar__nav a[href="/contacts"]')!;
    expect(people.parentElement).toBe(expander().parentElement);

    await act(async () => expander().click());
    expect(container.querySelector('main')?.textContent).toBe('Inbox route');
    expect(list()).toBeNull();
    expect(sidebar.querySelector('.chat-rail-body')).toBeNull();
    expect(expander().getAttribute('aria-expanded')).toBe('false');
    expect(expander().getAttribute('aria-label')).toBe('Show favorites and recent');
    expect(byTestId('sidebar-people-review', sidebar)?.textContent).toContain('1');

    await act(async () => people.click());
    expect(container.querySelector('main')?.textContent).toBe('Contacts route');
    expect(list()).toBeNull();

    await act(async () => expander().click());
    expect(container.querySelector('main')?.textContent).toBe('Contacts route');
    expect(list()).not.toBeNull();
  });

  it('keeps a closed People list for a new render in the same window and shows the same expander in the compact sheet', async () => {
    await mount('/');
    await act(async () => byTestId<HTMLButtonElement>('people-expander', container)!.click());
    act(() => root.unmount());
    router?.dispose();
    root = createRoot(container);
    compact = true;
    await mount('/');
    await act(async () => {
      byTestId<HTMLButtonElement>('shell-nav-toggle', container)!.click();
      await Promise.resolve();
    });
    const sheet = byTestId('shell-sidebar')!;
    expect(byTestId('people-list', sheet)).toBeNull();
    expect(byTestId('people-expander', sheet)?.getAttribute('aria-expanded')).toBe('false');
    await act(async () => byTestId<HTMLButtonElement>('people-expander', sheet)!.click());
    expect(byTestId('people-list', sheet)).not.toBeNull();
  });
});

// Value: protects=the left navigation collapses to an icon rail with the same destinations, names and counts, and
// collapse changes nothing else (left-navigation-layout "The left navigation collapses to an icon rail");
// fails_when=a rail control loses its name or count, the page or the history trail changes, focus is lost, or the
// compact sheet inherits the collapsed state; why_new=add-collapsible-left-navigation 4.1
describe('Collapsed rail', () => {
  const toggle = (): HTMLButtonElement => byTestId<HTMLButtonElement>('navigation-collapse-toggle', container)!;
  /** The accessible name: the label, or the text with the parts hidden from assistive technology left out. */
  const name = (el: Element): string => {
    const label = el.getAttribute('aria-label');
    if (label) return label;
    const copy = el.cloneNode(true) as Element;
    for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
    return copy.textContent ?? '';
  };

  it('collapses and expands without changing the page, and keeps names, counts and focus', async () => {
    const row = (source: 'gmail', accountId: string, unread: number) => ({
      source,
      accountId,
      all: unread,
      unread,
      starred: 0,
      threads: 0,
      threadsUnread: 0,
      attachments: 0,
    });
    Object.assign(brief(), {
      inboxFilterCounts: async () => [row('gmail', 'a', 8)],
      peopleReviewCounts: async () => ({ total: 1 }),
    });
    await mount('/inbox');
    await flush();
    const shell = byTestId('app-shell', container)!;
    const sidebar = byTestId('shell-sidebar', container)!;
    expect(sidebar.getAttribute('data-collapsed')).toBeNull();
    expect(toggle().getAttribute('aria-label')).toBe('Collapse navigation');
    const historyBefore = window.history.length;

    await act(async () => toggle().click());
    expect(sidebar.getAttribute('data-collapsed')).toBe('true');
    expect(shell.classList.contains('shell--collapsed')).toBe(true);
    expect(toggle().getAttribute('aria-label')).toBe('Expand navigation');
    expect(toggle().hasAttribute('data-state')).toBe(false);
    expect(toggle().hasAttribute('title')).toBe(false);
    expect(document.activeElement).toBe(toggle());
    expect(container.querySelector('main')?.textContent).toBe('Inbox route');
    expect(router!.state.location.pathname).toBe('/inbox');
    expect(window.history.length).toBe(historyBefore);
    // The same destinations in the same order, each with the name of its wide entry.
    const links = [...sidebar.querySelectorAll<HTMLAnchorElement>('.sidebar__nav a')];
    expect(links.map((link) => link.pathname)).toEqual(['/', '/inbox', '/knowledge']);
    expect(links.map(name)).toEqual(['Priorities', 'Inbox, 8 unread', 'Knowledge']);
    expect(sidebar.querySelector('.sidebar__compose a')?.textContent).toContain('New message');
    // The B is the wordmark link to Priorities; Expand navigation is its own control above the footer.
    const mark = sidebar.querySelector<HTMLAnchorElement>('a.sidebar__brand')!;
    expect(mark.textContent).toBe('B');
    expect(mark.getAttribute('aria-label')).toBe('Brief');
    expect(mark.pathname).toBe('/');
    expect(toggle().closest('.sidebar__rail-expand')).not.toBeNull();
    expect(toggle().closest('.chat-rail-footer')).toBeNull();
    expect(byTestId('people-menu-trigger', sidebar)?.textContent).toContain('People');
    expect(sidebar.querySelector('a[href="/settings"]')?.getAttribute('aria-label')).toBe('Settings');
    expect(byTestId('account-mode', sidebar)?.getAttribute('aria-label')).toBe('Accounts: All accounts');
    // Counts stay as badges; the current destination is marked.
    expect(byTestId('sidebar-inbox-unread', sidebar)?.textContent).toContain('8');
    // People has no count in the rail; its menu's All people row shows it.
    expect(byTestId('sidebar-people-review', sidebar)).toBeNull();
    expect(byTestId('people-menu-trigger', sidebar)?.textContent).toBe('personPeople');
    expect(sidebar.querySelector('a[href^="/inbox"]')?.getAttribute('aria-current')).toBe('page');
    // No People list in the rail, and no history chevrons.
    expect(byTestId('people-list', sidebar)).toBeNull();
    expect(byTestId('people-expander', sidebar)).toBeNull();

    await act(async () => links[2]!.click());
    expect(container.querySelector('main')?.textContent).toBe('Knowledge route');
    expect(sidebar.getAttribute('data-collapsed')).toBe('true');

    await act(async () => toggle().click());
    expect(sidebar.getAttribute('data-collapsed')).toBeNull();
    expect(shell.classList.contains('shell--collapsed')).toBe(false);
    expect(document.activeElement).toBe(toggle());
    expect(toggle().getAttribute('aria-label')).toBe('Collapse navigation');
    expect(container.querySelector('main')?.textContent).toBe('Knowledge route');
  });

  // Value: protects=the rail's Inbox badge shows a count above 999 as whole thousands with a K, People has no rail
  // badge, and the wide navigation, the People menu and the name read aloud keep the full number (left-navigation-layout "The left navigation
  // collapses to an icon rail"); fails_when=a 4-digit count overflows the badge or the full number is lost to
  // assistive technology; why_new=the owner's 2026-12-02 request
  it('shortens a rail count above 999 to thousands and keeps the full number elsewhere', async () => {
    const row = (unread: number) => ({
      source: 'gmail',
      accountId: 'a',
      all: unread,
      unread,
      starred: 0,
      threads: 0,
      threadsUnread: 0,
      attachments: 0,
    });
    Object.assign(brief(), {
      inboxFilterCounts: async () => [row(1999)],
      peopleReviewCounts: async () => ({ total: 12500 }),
    });
    await mount('/inbox');
    await flush();
    const sidebar = byTestId('shell-sidebar', container)!;
    const shown = (id: string, within: ParentNode = sidebar): string | null | undefined =>
      byTestId(id, within)?.querySelector('[aria-hidden="true"]')?.textContent;
    expect(shown('sidebar-inbox-unread')).toBe((1999).toLocaleString());
    expect(shown('sidebar-people-review')).toBe((12500).toLocaleString());

    await act(async () => toggle().click());
    expect(shown('sidebar-inbox-unread')).toBe('1K');
    expect(byTestId('sidebar-people-review', sidebar)).toBeNull();
    expect(byTestId('sidebar-inbox-unread', sidebar)?.textContent).toContain(`, ${(1999).toLocaleString()} unread`);
    // The People menu has room for the full number.
    await act(async () => byTestId<HTMLButtonElement>('people-menu-trigger', container)!.click());
    await flush();
    expect(shown('sidebar-people-review', byTestId('people-menu')!)).toBe((12500).toLocaleString());
  });

  it('shows no badge for a count of 0, a pending count or a failed count', async () => {
    Object.assign(brief(), {
      inboxFilterCounts: async () => {
        throw new Error('unavailable');
      },
      peopleReviewCounts: async () => ({ total: 0 }),
    });
    await mount('/');
    await act(async () => toggle().click());
    await flush();
    const sidebar = byTestId('shell-sidebar', container)!;
    expect(byTestId('sidebar-inbox-unread', sidebar)).toBeNull();
    expect(byTestId('sidebar-people-review', sidebar)).toBeNull();
  });

  it('keeps the compact sheet wide with no collapse button while the stored state is collapsed', async () => {
    await mount('/');
    await act(async () => toggle().click());
    act(() => root.unmount());
    router?.dispose();
    root = createRoot(container);
    compact = true;
    await mount('/');
    expect(byTestId('app-shell', container)!.classList.contains('shell--collapsed')).toBe(false);
    expect(container.querySelector('aside.sidebar')).toBeNull();
    await act(async () => {
      byTestId<HTMLButtonElement>('shell-nav-toggle', container)!.click();
      await Promise.resolve();
    });
    const sheet = byTestId('shell-sidebar')!;
    expect(sheet.getAttribute('data-collapsed')).toBeNull();
    expect(byTestId('navigation-collapse-toggle', sheet)).toBeNull();
    expect(byTestId('people-expander', sheet)).not.toBeNull();
    expect(sheet.querySelector('.sidebar__context-name')?.textContent).toBe('All accounts');
  });
});

// Value: protects=in the rail, People opens a menu with All people, Favorites and Recent that closes on a choice,
// on Escape, on a page change and at compact width (left-navigation-layout "People opens a menu in the rail");
// fails_when=the People icon navigates, the menu survives a navigation or an unavailable favorite opens something;
// why_new=add-collapsible-left-navigation 5.1
describe('People menu in the rail', () => {
  const trigger = (): HTMLButtonElement => byTestId<HTMLButtonElement>('people-menu-trigger', container)!;
  const menu = (): HTMLElement | null => byTestId('people-menu');
  async function openMenu(path = '/inbox'): Promise<void> {
    Object.assign(brief(), {
      peopleReviewCounts: async () => ({ total: 1 }),
      chatFavorites: async () => ({
        items: [favorite('C1', 'Release testing'), favorite('C2', 'Gone channel', false)],
        nextCursor: null,
        total: 2,
      }),
    });
    await mount(path);
    await act(async () => byTestId<HTMLButtonElement>('navigation-collapse-toggle', container)!.click());
    await flush();
    expect(menu()).toBeNull();
    await act(async () => trigger().click());
    await flush();
  }

  it('opens beside the rail without changing the page and lists All people, then the rail body', async () => {
    await openMenu();
    expect(container.querySelector('main')?.textContent).toBe('Inbox route');
    expect(trigger().getAttribute('aria-expanded')).toBe('true');
    const all = menu()!.querySelector<HTMLAnchorElement>('a[href="/contacts"]')!;
    expect(all.textContent).toContain('All people');
    expect(byTestId('sidebar-people-review', all)?.textContent).toContain('1');
    expect(menu()!.querySelectorAll('.chat-rail-body')).toHaveLength(1);
    expect(all.compareDocumentPosition(menu()!.querySelector('.chat-rail-body')!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(menu()!.textContent).toContain('Favorites');
    expect(menu()!.textContent).toContain('Release testing');
    // One New message and one rail body in the whole window.
    expect(document.querySelectorAll('.chat-rail-body')).toHaveLength(1);
    expect(menu()!.textContent).not.toContain('New message');
  });

  it('opens a favorite and closes; an unavailable favorite opens nothing', async () => {
    await openMenu();
    const rows = [...menu()!.querySelectorAll<HTMLAnchorElement>('[data-testid="chat-favorite-list"] a')];
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining('Release testing'),
      expect.stringContaining('Gone channel'),
    ]);
    await act(async () => rows[1]!.click());
    expect(container.querySelector('main')?.textContent).toBe('Inbox route');
    expect(menu()).not.toBeNull();
    await act(async () => rows[0]!.click());
    await flush();
    expect(container.querySelector('main')?.textContent).toBe('Chat conversation route');
    expect(menu()).toBeNull();
    expect(byTestId('shell-sidebar', container)?.getAttribute('data-collapsed')).toBe('true');
  });

  it('opens People from All people and closes', async () => {
    await openMenu();
    await act(async () => menu()!.querySelector<HTMLAnchorElement>('a[href="/contacts"]')!.click());
    await flush();
    expect(container.querySelector('main')?.textContent).toBe('Contacts route');
    expect(menu()).toBeNull();
  });

  it('closes on Escape and returns focus to the People control', async () => {
    await openMenu();
    await act(async () => {
      menu()!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      await Promise.resolve();
    });
    await flush();
    // Radix returns focus after the close render.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(menu()).toBeNull();
    expect(container.querySelector('main')?.textContent).toBe('Inbox route');
    expect(document.activeElement).toBe(trigger());
  });

  it('marks People as the current page in the rail on the People page', async () => {
    await openMenu('/contacts');
    expect(trigger().getAttribute('aria-current')).toBe('page');
    expect(trigger().classList.contains('active')).toBe(true);
  });

  it('closes when the page changes from elsewhere', async () => {
    await openMenu('/content');
    await act(async () => {
      await router!.navigate('/search');
    });
    await flush();
    expect(container.querySelector('main')?.textContent).toBe('Search route');
    expect(menu()).toBeNull();
  });

  it('closes when the window becomes compact', async () => {
    await openMenu();
    compact = true;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 900 });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
    });
    await flush();
    expect(menu()).toBeNull();
    expect(container.querySelector('aside.sidebar')).toBeNull();
  });
});

it('starts with the rail and keeps it collapsed while the pointer rests on it', async () => {
  resetNavigationLayoutForTests();
  await mount('/inbox');
  const sidebar = byTestId('shell-sidebar', container)!;
  expect(sidebar.getAttribute('data-collapsed')).toBe('true');
  await act(async () => {
    sidebar.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 250));
  });
  expect(sidebar.getAttribute('data-collapsed')).toBe('true');
  expect(byTestId('navigation-collapse-toggle', container)?.getAttribute('aria-label')).toBe('Expand navigation');
});
