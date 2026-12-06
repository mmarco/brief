// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, Route, RouterProvider, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './AppShell.js';
import { setBriefForTests } from '../lib/brief.js';
import { inboxFilterCounts } from '../lib/useInboxFilterCounts.js';
import { resetNavigationLayoutForTests, setNavigationCollapsed } from '../lib/navigationLayout.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement, root: Root, router: ReturnType<typeof createMemoryRouter> | undefined;
const NativeRequest = Request;
const setChatNavigation = vi.fn(async (state: unknown) => state);

/** The routed page: its address, and on an Ask route the routed Ask question field. */
function Where(): JSX.Element {
  const { pathname } = useLocation();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('main', null, pathname),
    pathname.startsWith('/ask') ? React.createElement('textarea', { 'data-testid': 'ask-question' }) : null,
  );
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
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  // A desktop window starts with the icon rail; this fixture exercises the explicitly expanded navigation.
  resetNavigationLayoutForTests();
  setNavigationCollapsed(false);
  Object.assign(window, {
    matchMedia: () => ({
      matches: false,
      media: '(max-width: 1100px)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  setChatNavigation.mockClear();
  inboxFilterCounts.clear();
  const page = async () => ({ items: [], nextCursor: null, total: 0 });
  setBriefForTests({
    listChats: async () => ({ rows: [], nextCursor: null }),
    chatNavigation: async () => ({
      mode: 'brief',
      sources: ['slack', 'whatsapp', 'imessage'],
      accountIds: [],
      hiddenAccountIds: [],
    }),
    setChatNavigation,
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
    chatConversations: page,
    chatFavorites: page,
    chatThreads: page,
    onChatsChanged: () => () => undefined,
    search: async () => ({ contacts: [], content: [], contentStatus: 'ok' }),
    ask: vi.fn(),
  });
});

afterEach(() => {
  act(() => root.unmount());
  router?.dispose();
  router = undefined;
  container.remove();
  vi.unstubAllGlobals();
});

// dock-assistant-beside-search: Assistant left the sidebar for the top bar. On a routed Ask visit its button
// focuses the routed question instead of opening a second composer, and the wide navigation keeps the messaging rail.
it('reaches Assistant from the top bar on restored sessions and keeps the messaging rail', async () => {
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
              React.createElement(Route, { path: '*', element: React.createElement(Where) }),
            ),
          ),
        },
      ],
      { initialEntries: ['/ask/saved'] },
    );
    root.render(React.createElement(RouterProvider, { router }));
  });
  for (let i = 0; i < 3; i++) await act(async () => {});
  const sidebar = container.querySelector('aside.sidebar')!;
  expect(sidebar.querySelector('a[href^="/ask"]')).toBeNull();
  expect(sidebar.querySelector('.chat-mode-tabs')).toBeNull();
  expect(sidebar.querySelector('.sidebar__compose')?.textContent).toContain('New message');
  expect(sidebar.querySelector('.chat-rail-body')?.textContent).toContain('Favorites');
  expect(container.querySelector('main')?.textContent).toBe('/ask/saved');

  const assistant = container.querySelector<HTMLButtonElement>('header button[aria-label="Assistant"]')!;
  expect(assistant.getAttribute('aria-expanded')).toBe('false');
  await act(async () => assistant.click());
  expect(document.activeElement).toBe(container.querySelector('[data-testid="ask-question"]'));
  expect(container.querySelector('#assistant-dock')).toBeNull();
  expect(container.querySelector('main')?.textContent).toBe('/ask/saved');
  expect(setChatNavigation).not.toHaveBeenCalled();
});
