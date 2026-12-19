// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { ChatRail } from './ChatRail';
import { ChatNavigationCache, readNavigationPage } from '../../lib/chatNavigationCache';
import type { ChatPage, ChatSource, SourceConversation } from '../../../../shared/web/chat';
import { setBriefForTests } from '../../lib/brief.js';
const state = vi.hoisted(() => ({
  navigation: {
    mode: 'chat',
    sources: ['slack'] as Array<ChatSource>,
    accountIds: [] as string[],
    hiddenAccountIds: [] as string[],
  },
  error: '',
  summaries: [],
  choose: vi.fn(),
  cache: null as unknown as ChatNavigationCache,
}));
vi.mock('../../lib/chatState', () => ({ useChatState: () => state }));
vi.mock('react-virtuoso', () => ({
  Virtuoso: React.forwardRef(
    (
      {
        data,
        itemContent,
        computeItemKey,
      }: {
        data: SourceConversation[];
        itemContent: (index: number, row: SourceConversation) => JSX.Element;
        computeItemKey?: (index: number, row: SourceConversation) => string;
      },
      _ref,
    ) =>
      React.createElement(
        React.Fragment,
        null,
        ...data.map((row, index) =>
          React.createElement(
            'div',
            { key: computeItemKey?.(index, row) ?? row.nativeConversationId },
            itemContent(index, row),
          ),
        ),
      ),
  ),
}));
let root: Root | undefined, container: HTMLDivElement | undefined;
beforeEach(() => {
  state.navigation.sources = ['slack'];
  state.cache = new ChatNavigationCache(readNavigationPage);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
  state.cache.dispose();
  state.navigation.accountIds = [];
  vi.useRealTimers();
});
const row = (id: string, kind: SourceConversation['kind'] = 'direct'): SourceConversation => ({
  source: 'slack',
  accountId: 'a',
  nativeConversationId: id,
  label: id,
  kind,
  newest: 1,
  count: 1,
  unread: 0,
  enabled: true,
  coverage: null,
  archived: false,
  selected: true,
  unavailable: false,
});
const page = (
  items: SourceConversation[],
  nextCursor: string | null = null,
  total = items.length,
): ChatPage<SourceConversation> => ({ items, total, nextCursor });
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
async function render() {
  await act(async () => {
    if (!root) {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      container = document.createElement('div');
      document.body.append(container);
      root = createRoot(container);
    }
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/chat/conversation/a/DOLD?source=slack'] },
        React.createElement(ChatRail, { onNavigate: () => {} }),
      ),
    );
  });
}
function bridge(over: Record<string, unknown>) {
  setBriefForTests({
    chatConversations: async () => page([]),
    chatFavorites: async () => page([]),
    chatThreads: async () => page([]),
    ...over,
  });
}
const button = (label: string) => container!.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
// unify-teams-shared-surfaces task 4.3: Teams rows come from the shared reads, in main's order, with one set of page
// controls and no Teams read of its own.
it('renders Teams and Slack rows in the order main returned, with one More conversations and no Teams favorites pager', async () => {
  const teams = (id: string, kind: SourceConversation['kind'] = 'channel'): SourceConversation => ({
    ...row(id, kind),
    source: 'teams',
    accountId: 't',
  });
  const readTeamsView = vi.fn();
  const chatConversations = vi.fn(async ({ order }: { order?: string }) =>
    order === 'recent'
      ? // Times that a client sort by time or by label would reorder: the rail keeps main's order.
        page([
          { ...row('zulu'), newest: 1 },
          { ...teams('Alpha'), newest: 3 },
          { ...row('mike'), newest: 2 },
        ])
      : page([teams('Alpha'), row('bravo'), teams('Charlie', 'group')], 'next'),
  );
  const favorite = (id: string, source: ChatSource, label: string) => ({
    id,
    target: { kind: 'conversation' as const, conversation: { source, accountId: 'a', nativeConversationId: id } },
    label,
    available: true,
    createdAt: 1,
    conversationKind: 'channel' as const,
  });
  bridge({
    readTeamsView,
    chatConversations,
    chatFavorites: async () => ({
      items: [favorite('f1', 'teams', 'Design'), favorite('f2', 'slack', 'general')],
      total: 2,
      nextCursor: null,
    }),
  });
  state.navigation.sources = ['slack', 'teams'];
  await render();
  const recent = () =>
    [...container!.querySelectorAll('[data-testid="chat-recent-list"] .chat-rail-row__label')].map(
      (n) => n.textContent,
    );
  expect(recent()).toEqual(['zulu', 'Alpha', 'mike']);
  const teamsRow = container!.querySelector('[data-testid="chat-recent-list"] a[data-navigation-key*="teams"]');
  expect(teamsRow?.querySelector('.chat-source-logo, img, [data-source]')).not.toBeNull();
  expect(teamsRow?.getAttribute('href')).toContain('source=teams');
  expect(teamsRow?.getAttribute('title')).toBe('Alpha · MS Teams');
  expect(container!.querySelector('[data-testid="chat-favorite-list"] a')?.getAttribute('title')).toBe(
    'Design · MS Teams',
  );
  await act(async () => button('Show all conversations').click());
  expect(recent()).toEqual(['Alpha', 'bravo', 'Charlie']);
  const more = [...container!.querySelectorAll('button')].filter((b) => b.textContent === 'More conversations');
  expect(more).toHaveLength(1);
  const favorites = container!.querySelector('[data-testid="chat-favorite-list"]')!;
  expect([...favorites.querySelectorAll('.chat-rail-row__label')].map((n) => n.textContent)).toEqual([
    'Design',
    'general',
  ]);
  expect(container!.textContent).not.toContain('More Teams favorites');
  expect(readTeamsView).not.toHaveBeenCalled();
});
it('requests one mixed recent catalog and reuses alphabetical pages across remounts', async () => {
  const direct = row('Latest DM', 'direct');
  const channel = row('Release', 'channel');
  const catalog = vi.fn(async ({ order, cursor }: { order: string; cursor?: string }) =>
    order === 'recent'
      ? page([direct, channel], null, 2)
      : cursor
        ? page([channel], null, 2)
        : page([direct], 'next', 2),
  );
  bridge({ chatConversations: catalog });
  await render();
  const rows = () =>
    [...container!.querySelectorAll('[data-testid="chat-recent-list"] .chat-rail-row__label')].map(
      (link) => link.textContent,
    );
  expect(rows()).toEqual(['Latest DM', 'Release']);
  expect(catalog).toHaveBeenCalledWith(
    expect.objectContaining({
      kinds: ['channel', 'private', 'direct', 'group'],
      order: 'recent',
    }),
  );
  await act(async () => button('Show all conversations').click());
  expect(rows()).toEqual(['Latest DM']);
  await act(async () =>
    [...container!.querySelectorAll('button')].find((b) => b.textContent === 'More conversations')!.click(),
  );
  expect(rows()).toEqual(['Latest DM', 'Release']);
  expect(catalog).toHaveBeenLastCalledWith(expect.objectContaining({ order: 'alphabetical', cursor: 'next' }));
  await act(async () => button('Show recent conversations').click());
  expect(rows()).toEqual(['Latest DM', 'Release']);
  expect(catalog).toHaveBeenCalledTimes(3);
});

it('lists every favorite with no hidden-favorites control', async () => {
  const favorites = [
    { ...row('DM'), kind: 'direct' as const },
    { ...row('Group'), kind: 'group' as const },
    { ...row('Channel'), kind: 'channel' as const },
    { ...row('Private'), kind: 'private' as const },
  ].map((conversation) => ({
    id: conversation.nativeConversationId,
    target: { kind: 'conversation' as const, conversation },
    label: conversation.label,
    available: true,
    createdAt: null,
    conversationKind: conversation.kind,
  }));
  const read = vi.fn(async (_request: Record<string, unknown>) => ({
    items: favorites,
    total: 4,
    nextCursor: null as string | null,
  }));
  bridge({ chatFavorites: read });
  await render();
  expect(container!.querySelector('section[aria-label="Favorites"]')).not.toBeNull();
  expect(
    [...container!.querySelectorAll('[data-testid="chat-favorite-list"] a > .brief-icon')].map(
      (icon) => icon.textContent,
    ),
  ).toEqual(['person', 'group', 'tag', 'lock']);
  expect(container!.textContent).not.toContain('Manage favorites');
  expect(button('Show more favorites')).toBeNull();
  expect(button('Show fewer favorites')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
  expect(Object.keys(read.mock.calls[0]![0]).sort()).toEqual(['scope']);
  read.mockResolvedValue({ items: [], total: 0, nextCursor: null });
  state.navigation.sources = [];
  await render();
  expect(
    container!.querySelector('section[aria-label="Favorites"] .chat-rail-heading button[aria-label="Manage sources"]'),
  ).not.toBeNull();
  expect(button('Show more favorites')).toBeNull();
  expect(button('Show fewer favorites')).toBeNull();
});

it('Show more loads the next 50 and Show less returns to the first page', async () => {
  const favorites = Array.from({ length: 120 }, (_, i) => ({
    id: `favorite${i}`,
    target: { kind: 'conversation' as const, conversation: row(`D${i}`) },
    label: `Favorite ${i}`,
    available: true,
    createdAt: null,
    conversationKind: 'direct' as const,
  }));
  const read = vi.fn(async (request: { cursor?: string }) => {
    const start = request.cursor ? Number(request.cursor) : 0;
    return {
      items: favorites.slice(start, start + 50),
      total: 120,
      nextCursor: start + 50 < 120 ? String(start + 50) : null,
    };
  });
  const shown = () => container!.querySelectorAll('[data-testid="chat-favorite-list"] a').length;
  bridge({ chatFavorites: read });
  await render();
  expect(shown()).toBe(50);
  expect(button('Show fewer favorites')).toBeNull();
  expect(button('Show more favorites').previousElementSibling?.getAttribute('data-testid')).toBe('chat-favorite-list');
  await act(async () => button('Show more favorites').click());
  expect(shown()).toBe(100);
  await act(async () => button('Show more favorites').click());
  expect(shown()).toBe(120);
  expect(button('Show more favorites')).toBeNull();
  expect(read.mock.calls.map((call) => call[0].cursor)).toEqual([undefined, '50', '100']);
  act(() => root!.unmount());
  root = undefined;
  container!.remove();
  await render();
  expect(shown()).toBe(120);
  await act(async () => button('Show fewer favorites').click());
  expect(shown()).toBe(50);
  expect(container!.textContent).toContain('Favorite 49');
  expect(container!.textContent).not.toContain('Favorite 50');
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => button('Show more favorites').click());
  expect(shown()).toBe(100);
  expect(read.mock.calls.at(-1)?.[0]).toMatchObject({ cursor: '50' });
});
it('rejects old scope replies, retains rows during failure, and retries without navigation', async () => {
  const late = deferred<ChatPage<SourceConversation>>();
  const catalog = vi
    .fn()
    .mockReturnValueOnce(late.promise)
    .mockResolvedValue(page([row('held')], null, 1));
  bridge({ chatConversations: catalog });
  await render();
  state.navigation.accountIds = ['a'];
  await render();
  await act(async () => late.resolve(page([row('STALE')])));
  expect(container!.textContent).not.toContain('STALE');
  catalog.mockRejectedValue(new Error('reader-unavailable'));
  await act(async () => {
    state.cache.invalidate(['a']);
    await new Promise((resolve) => setTimeout(resolve, 90));
  });
  expect(container!.textContent).toContain('held');
  expect(container!.textContent).toContain('Navigation unavailable');
  expect(container!.querySelector('[aria-current="page"]')).toBeNull();
  catalog.mockResolvedValue(page([row('recovered')]));
  await act(async () =>
    [...container!.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === 'Retry conversations')!
      .click(),
  );
  expect(container!.textContent).toContain('recovered');
});

it('shows only positive mute evidence for WhatsApp finite/permanent rows and favorite shortcuts', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1000);
  state.navigation.sources = ['slack', 'whatsapp', 'imessage'];
  const finite = {
      ...row('finite'),
      source: 'whatsapp' as const,
      unread: 2,
      mute: { state: 'until' as const, until: 2000 },
    },
    permanent = { ...row('permanent'), source: 'whatsapp' as const, mute: { state: 'permanent' as const } },
    unknown = { ...row('unknown'), mute: { state: 'unknown' as const } },
    unsupported = { ...row('imsg'), source: 'imessage' as const, mute: { state: 'unsupported' as const } },
    expired = { ...row('expired'), mute: { state: 'until' as const, until: 500 } };
  bridge({
    chatConversations: async (request: { kinds: string[] }) =>
      request.kinds.includes('direct') ? page([finite, permanent, unknown, unsupported, expired]) : page([]),
    chatFavorites: async () => ({
      items: [
        {
          id: 'native',
          target: { kind: 'conversation', conversation: permanent },
          label: 'Favorite',
          available: true,
          createdAt: null,
          origins: ['provider'],
          mute: permanent.mute,
        },
      ],
      nextCursor: null,
      total: 1,
    }),
  });
  await render();
  expect(container!.querySelectorAll('[aria-label="Muted"]')).toHaveLength(3);
  expect(container!.querySelectorAll('.chat-rail-row--muted')).toHaveLength(2);
});

it('retains focused conversation identity when displayed names and alphabetical position change', async () => {
  const catalog = vi.fn(async () => page([row('A'), row('B')]));
  bridge({ chatConversations: catalog });
  await render();
  const link = [...container!.querySelectorAll<HTMLElement>('[data-testid="chat-recent-list"] a')].find(
    (node) => node.dataset.navigationKey === JSON.stringify(['slack', 'a', 'B']),
  )!;
  link.focus();
  catalog.mockResolvedValue(page([{ ...row('B'), label: 'New name' }, row('A')]));
  await act(async () => {
    state.cache.invalidate(['a']);
    await new Promise((resolve) => setTimeout(resolve, 90));
  });
  expect(document.activeElement?.textContent).toContain('New name');
  expect(document.activeElement?.getAttribute('data-navigation-key')).toBe(JSON.stringify(['slack', 'a', 'B']));
});

it('has no catch-up entries and reads no catch-up count; the source selector follows New chat', async () => {
  const chatThreadCount = vi.fn(async () => 0),
    chatDrafts = vi.fn(async () => ({ items: [], nextCursor: null, total: 0 }));
  bridge({ chatThreadCount, chatDrafts, chatConversations: async () => page([row('Ready')]) });
  await render();
  for (const href of ['/chat/unread', '/chat/threads', '/chat/drafts'])
    expect(container!.querySelector(`a[href="${href}"]`)).toBeNull();
  // New message is in the shell's navigation now (AppShell), so the rail starts with Favorites.
  expect(container!.querySelector('.chat-new-button')).toBeNull();
  expect(container!.querySelector('section')?.getAttribute('aria-label')).toBe('Favorites');
  expect(chatThreadCount).not.toHaveBeenCalled();
  expect(chatDrafts).not.toHaveBeenCalled();
});

// Value: protects=the Manage sources trigger on the Favorites band is the source marks alone, with a chevron only
// when no source is selected so the control stays visible (manuscript-design-system "The messaging rail uses the
// shared control geometry", Show sources); fails_when=the chevron returns beside the marks, or an empty selection
// leaves a trigger with nothing to see; why_new=the owner's 2026-12-02 request to remove the chevron
it('shows the source marks without a chevron, and a chevron alone when no source is selected', async () => {
  bridge({});
  const before = state.navigation.sources;
  const trigger = (): HTMLElement => container!.querySelector<HTMLElement>('button.chat-source-picker')!;
  try {
    state.navigation.sources = ['slack'];
    await render();
    expect(trigger().getAttribute('aria-label')).toBe('Manage sources');
    expect(trigger().querySelector('.chat-source-stack')?.children).toHaveLength(1);
    expect(trigger().querySelector(':scope > .brief-icon')).toBeNull();
    state.navigation.sources = [];
    await render();
    expect(trigger().querySelector('.chat-source-stack')?.children).toHaveLength(0);
    expect(trigger().querySelector(':scope > .brief-icon')?.textContent).toBe('expand_more');
  } finally {
    state.navigation.sources = before;
  }
});

// Value: protects=the Manage sources menu shows above the People menu of the icon rail, which is a popover;
// fails_when=the menu's layer is at or below the popover layer (the menu then opens behind the People menu);
// why_new=Teams regression fix 2026-12-14
it('layers the Manage sources menu above the popover that can hold the rail', () => {
  const layer = (css: string, selector: string): number => {
    // The first rule of this selector that sets a layer; a grouped rule can end with the same selector.
    const rules = css.split(`\n${selector} {`).slice(1);
    const value = rules.map((rest) => /z-index: (\d+);/.exec(rest.slice(0, rest.indexOf('}')))?.[1]).find(Boolean);
    expect(value).toBeDefined();
    return Number(value);
  };
  const popover = layer(readFileSync('src/renderer/src/components/ui/ui.css', 'utf8'), '.brief-ui-popover');
  const menu = layer(readFileSync('src/renderer/src/styles/chat.css', 'utf8'), '.chat-source-menu.brief-ui-menu');
  expect(menu).toBeGreaterThan(popover);
});
