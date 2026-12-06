// @vitest-environment jsdom
/** /settings and /settings/:section (settings-brand-accounts): a missing or unknown section opens General, and nothing is requested beyond the page's reads. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
vi.mock('../components/AiSettingsSection', () => ({
  AiSettingsSection: ({ focus }: { focus?: string }) =>
    React.createElement('p', { 'data-focus': focus ?? 'none' }, 'Ask settings'),
}));
vi.mock('../components/SourceEmbeddingSection', () => ({
  SourceEmbeddingSection: () => React.createElement('p', null, 'Semantic search settings'),
}));
import { SettingsPage } from './SettingsPage';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

async function open(path: string) {
  // A fresh router per visit: MemoryRouter reads its entries only when it mounts.
  act(() => root.unmount());
  root = createRoot(host);
  const api = {
    getPreferences: vi.fn(async () => ({
      permissions: { full_disk_access: 'granted', contacts: 'granted', calendars: 'granted', automation: 'unprompted' },
    })),
    connectConnector: vi.fn(),
  };
  setBriefForTests(
    new Proxy(api as Record<string, unknown>, {
      get: (t, n: string) =>
        t[n] ?? (n.startsWith('on') ? () => () => {} : n.startsWith('list') ? async () => [] : async () => undefined),
    }),
  );
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/settings', element: React.createElement(SettingsPage) }),
          React.createElement(Route, { path: '/settings/:section', element: React.createElement(SettingsPage) }),
        ),
      ),
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  return api;
}

it('opens General for /settings and for an unknown section, and connects nothing', async () => {
  for (const path of ['/settings', '/settings/unknown']) {
    const api = await open(path);
    expect(host.querySelector('[data-testid="settings-brief-general"]'), path).not.toBeNull();
    expect(host.querySelector('[data-testid="settings-appearance"]')).not.toBeNull();
    // The app version is the last line of General; the sidebar no longer has it.
    expect(host.querySelector('[data-testid="settings-version"]')?.textContent).toMatch(/^Brief v\d/);
    expect(api.connectConnector).not.toHaveBeenCalled();
  }
});

it('opens Ask and Search with their own settings, and a back link once a section is chosen', async () => {
  await open('/settings/ask');
  expect(host.textContent).toContain('Ask settings');
  expect(host.querySelector('.settings-page__back')?.getAttribute('href')).toBe('/settings');
  expect(host.querySelector('.settings-page')?.getAttribute('data-chosen')).toBe('true');
  await open('/settings/search');
  expect(host.textContent).toContain('Semantic search settings');
  expect(host.querySelector('a[href="/__debug"]')).not.toBeNull();
});

it('opens People at /settings/people, keeps it on reload, and analyzes nothing by navigating', async () => {
  for (let visit = 0; visit < 2; visit++) {
    const api = await open('/settings/people');
    expect(host.querySelector('[data-testid="settings-brief-people"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="settings-section-people"]')?.getAttribute('aria-current')).toBe('page');
    expect((api as Record<string, unknown>).retryContactGroupSuggestions).toBeUndefined();
  }
  const list = [...host.querySelectorAll('[data-testid^="settings-section-"]')].map((a) =>
    a.getAttribute('data-testid'),
  );
  expect(list.slice(0, 4)).toEqual([
    'settings-section-general',
    'settings-section-search-and-assistant',
    'settings-section-people',
    'settings-section-attention-rules',
  ]);
});

it('selects Search for an unknown tab and keeps both destinations reachable', async () => {
  await open('/settings/search-and-assistant?tab=unknown');
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('Search');
  expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(['Search', 'AI provider']);
  expect(host.textContent).toContain('Semantic search settings');
});

// Value: protects=settings-brand-accounts "An old tab link" (unify-ai-provider 7.2): links to the former Ask and Inbox
// priority matching tabs open AI provider, the second at its matching section; fails_when=an old link opens Search
it.each([
  ['/settings/search-and-assistant?tab=ai-provider', 'none'],
  ['/settings/search-and-assistant?tab=ask', 'none'],
  ['/settings/ask', 'none'],
  ['/settings/search-and-assistant?tab=inbox-priority-matching', 'matching'],
  ['/settings/search-and-assistant?tab=ai-provider&section=matching', 'matching'],
])('opens AI provider for %s', async (path, focus) => {
  await open(path);
  expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe('AI provider');
  expect(host.querySelector('[data-focus]')?.getAttribute('data-focus')).toBe(focus);
});
