// @vitest-environment jsdom
/** The Settings list: Brief's pages, then the brands with their summaries; links keep the page in the address. */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { NavigationHistoryRow } from '../NavigationHistoryRow';
import { NavigationHistoryProvider } from '../../lib/navigationHistoryContext';
import { SettingsList } from './SettingsList';
import { brandViews } from '../../lib/settingsBrands';
import type { SourceSyncSnapshot } from '../../../../shared/web/sourceSyncStatus';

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
});

const brands = brandViews([
  { id: 'apple-calendar', status: 'connected' },
  { id: 'imessage', status: 'permission-denied' },
]);
const render = (current: Parameters<typeof SettingsList>[0]['current']) =>
  act(() =>
    root.render(React.createElement(MemoryRouter, null, React.createElement(SettingsList, { current, brands }))),
  );

function Pathname(): React.ReactElement {
  const location = useLocation();
  return React.createElement('output', { 'data-testid': 'settings-path' }, location.pathname);
}

it('keeps Settings as the predecessor when a brand section opens', () => {
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/settings'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(SettingsList, { current: 'general', brands }),
          React.createElement(NavigationHistoryRow),
          React.createElement(Pathname),
        ),
      ),
    ),
  );
  act(() => host.querySelector<HTMLAnchorElement>('[data-testid="settings-section-google"]')!.click());
  expect(host.querySelector('[data-testid="settings-path"]')?.textContent).toBe('/settings/google');
  const back = host.querySelector<HTMLButtonElement>('.navigation-history__button');
  expect(back?.getAttribute('aria-label')).toMatch(/^Back to Settings/);
  act(() => back!.click());
  expect(host.querySelector('[data-testid="settings-path"]')?.textContent).toBe('/settings');
  const forward = host.querySelectorAll<HTMLButtonElement>('.navigation-history__button')[1];
  expect(forward?.getAttribute('aria-label')).toMatch(/^Forward to Settings/);
  act(() => forward!.click());
  expect(host.querySelector('[data-testid="settings-path"]')?.textContent).toBe('/settings/google');
});

it('lists Brief pages, then the brands, each linking to its section', () => {
  render('google');
  const links = [...host.querySelectorAll('a')];
  expect(links.map((a) => a.getAttribute('href'))).toEqual([
    '/settings/general',
    '/settings/search-and-assistant?tab=search',
    '/settings/automatic-downloads',
    '/settings/people',
    '/contacts?view=attention',
    '/settings/apple',
    '/settings/google',
    '/settings/microsoft',
    '/settings/whatsapp',
    '/settings/slack',
    '/settings/obsidian',
    '/content',
  ]);
  expect(host.querySelector('[aria-current="page"]')?.getAttribute('href')).toBe('/settings/google');
});

it("names a brand's most urgent state in its summary", () => {
  render('general');
  expect(host.querySelector('[data-testid="settings-summary-apple"]')?.textContent).toBe('Full Disk Access needed');
  expect(host.querySelector('[data-testid="settings-summary-whatsapp"]')?.textContent).toBe('Not connected');
});

it('moves between items with Up and Down', () => {
  render('general');
  const links = [...host.querySelectorAll<HTMLAnchorElement>('a')];
  links[0]!.focus();
  act(() => {
    links[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(document.activeElement).toBe(links[1]);
  act(() => {
    links[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  });
  act(() => {
    links[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
  });
  expect(document.activeElement).toBe(links[links.length - 1]);
});

it('opens a brand status on tap without navigating and summarizes its affected accounts', async () => {
  const accounts = brandViews([
    {
      id: 'gmail',
      status: 'connected',
      accounts: [
        { id: 'one', key: 'first@example.com', label: 'First', count: 1, state: 'connected' },
        { id: 'two', key: 'second@example.com', label: 'Second', count: 0, state: 'sign-in-needed' },
      ],
    },
  ]);
  const show = (availability: 'current' | 'unavailable') =>
    act(() =>
      root.render(
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(SettingsList, { current: 'general', brands: accounts, availability }),
          React.createElement(Pathname),
        ),
      ),
    );
  show('current');
  const row = host.querySelector('[data-testid="settings-section-google"]')!.parentElement!;
  expect(host.querySelectorAll('[data-testid="settings-section-google"]')).toHaveLength(1);
  expect(row.querySelector('small')?.textContent).toContain('2 accounts');
  expect(row.querySelector('small')?.textContent).toContain('needs sign-in');
  expect(host.querySelector('a[href*="second%40example.com"]')).toBeNull();
  const mark = row.querySelector('button')!;
  await act(async () => mark.click());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Gmail');
  expect(host.querySelector('output')?.textContent).toBe('/');
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  show('unavailable');
  expect(mark.getAttribute('aria-label')).toContain('Status unavailable');
});

it('names a current import failure on the status control and explains it in the tooltip', async () => {
  const accounts = brandViews([
    {
      id: 'outlook-mail',
      status: 'connected',
      accounts: [{ id: 'one', key: 'one@example.com', label: 'One', count: 2, state: 'connected' }],
    },
  ]);
  const sync: SourceSyncSnapshot = {
    source: 'outlook-mail',
    accountId: 'one',
    label: null,
    enabled: true,
    status: 'waiting-to-retry',
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextEligibleAt: null,
    errorCode: 'outlook-mail-conversation-unavailable',
    filePending: 0,
    fileFailed: 0,
    projectionPending: 0,
    projectionFailed: 0,
  };
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SettingsList, { current: 'general', brands: accounts, syncStatuses: [sync] }),
      ),
    ),
  );
  const mark = host.querySelector<HTMLButtonElement>('[data-testid="settings-summary-microsoft"]')!;
  expect(mark.getAttribute('aria-label')).toBe('Show Microsoft status: 1 account · Import stopped');
  await act(async () => mark.click());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Import stopped');
});

it('keeps multiple accounts summarized in one selected brand row', () => {
  const accounts = brandViews([
    {
      id: 'outlook-mail',
      status: 'connected',
      accounts: [
        { id: 'one', key: 'one@example.com', label: 'One', count: 2, state: 'connected' },
        { id: 'two', key: 'two@example.com', label: 'Two', count: 3, state: 'sign-in-needed' },
      ],
    },
  ]);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SettingsList, { current: 'microsoft', brands: accounts }),
      ),
    ),
  );
  const row = host.querySelector<HTMLAnchorElement>('[data-testid="settings-section-microsoft"]')!;
  expect(row.getAttribute('href')).toBe('/settings/microsoft');
  expect(row.getAttribute('aria-current')).toBe('page');
  expect(row.textContent).toContain('2 accounts');
  expect(row.textContent).toContain('needs sign-in');
  expect(host.querySelectorAll('.settings-list__row--account')).toHaveLength(0);
});

it('keeps the brand selected for a deep-linked account', () => {
  const accounts = brandViews([
    {
      id: 'outlook-mail',
      status: 'connected',
      accounts: [
        { id: 'one', key: 'one@example.com', label: 'One', count: 2, state: 'connected' },
        { id: 'two', key: 'two@example.com', label: 'Two', count: 3, state: 'connected' },
      ],
    },
  ]);
  const key = accounts.find((brand) => brand.id === 'microsoft')!.blocks[1]!.key;
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [`/settings/microsoft?account=${encodeURIComponent(key)}`] },
        React.createElement(SettingsList, { current: 'microsoft', brands: accounts }),
      ),
    ),
  );
  const selected = host.querySelector<HTMLAnchorElement>('a[aria-current="page"]')!;
  expect(selected.getAttribute('href')).toBe('/settings/microsoft');
});

it('summarizes one iCloud account and Messages on this Mac in the Apple row', () => {
  const accounts = brandViews([
    {
      id: 'apple-mail',
      status: 'connected',
      accounts: [{ id: 'mail', key: 'me@icloud.com', label: 'iCloud Mail', count: 2, state: 'connected' }],
    },
    {
      id: 'imessage',
      status: 'connected',
      retainedAccounts: [{ id: 'messages', label: 'Messages on this Mac', count: 3, enabled: true, cleanup: null }],
    },
  ]);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SettingsList, { current: 'apple', brands: accounts }),
      ),
    ),
  );
  const row = host.querySelector<HTMLAnchorElement>('[data-testid="settings-section-apple"]')!;
  expect(row.textContent).toContain('1 account');
  expect(host.querySelectorAll('.settings-list__row--account')).toHaveLength(0);
});

it('keeps a sync-reported lost sign-in visible in the brand row', () => {
  const accounts = brandViews([
    {
      id: 'outlook-mail',
      status: 'connected',
      accounts: [
        { id: 'one', key: 'one@example.com', label: 'One', count: 2, state: 'connected' },
        { id: 'two', key: 'two@example.com', label: 'Two', count: 3, state: 'connected' },
      ],
    },
  ]);
  const sync: SourceSyncSnapshot = {
    accountId: 'two',
    source: 'outlook-mail',
    label: null,
    enabled: true,
    status: 'reconnect-required',
    lastAttemptAt: null,
    lastSuccessAt: null,
    nextEligibleAt: null,
    errorCode: null,
    filePending: 0,
    fileFailed: 0,
    projectionPending: 0,
    projectionFailed: 0,
  };
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SettingsList, { current: 'microsoft', brands: accounts, syncStatuses: [sync] }),
      ),
    ),
  );
  const row = host.querySelector<HTMLAnchorElement>('[data-testid="settings-section-microsoft"]')!;
  expect(row.textContent).toContain('needs sign-in');
});

it('keeps sign-in status and brand links without group repair in the index', () => {
  const account = (key: string, state: 'sign-in-needed' | 'sign-in-again') => ({
    id: `${key}#id`,
    key,
    label: key,
    count: 1,
    state,
  });
  const needing = brandViews([
    {
      id: 'gmail',
      status: 'connected',
      accounts: [account('ada@example.com', 'sign-in-needed'), account('carol@example.com', 'sign-in-needed')],
    },
    { id: 'slack', status: 'connected', accounts: [account('slack:T1:U1', 'sign-in-again')] },
  ]);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SettingsList, {
          current: 'google',
          brands: needing,
        }),
      ),
    ),
  );
  expect(host.querySelector('[data-testid="repair-sign-ins"]')).toBeNull();
  const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  expect(hrefs).toContain('/settings/google');
  expect(hrefs).toContain('/settings/slack');
  expect(host.textContent).toContain('needs sign-in');
});
