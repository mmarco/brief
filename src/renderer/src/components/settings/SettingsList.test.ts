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
    '/settings/people',
    '/contacts?view=attention',
    '/settings/apple',
    '/settings/apple',
    '/settings/google',
    '/settings/microsoft',
    '/settings/whatsapp',
    '/settings/obsidian',
    '/settings/slack',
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

it('opens a status on tap without navigating and exposes the failure only on its account', async () => {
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
  const row = host.querySelector<HTMLAnchorElement>('a[href*="second%40example.com"]')!.parentElement!;
  expect(row.querySelector('small')?.textContent).toMatch(/Gmail/);
  expect(host.querySelector('a[href*="first%40example.com"]')?.parentElement?.querySelector('small')).toBeNull();
  const mark = row.querySelector('button')!;
  await act(async () => mark.click());
  expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('Gmail');
  expect(host.querySelector('output')?.textContent).toBe('/');
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(document.querySelector('[role="tooltip"]')).toBeNull();
  show('unavailable');
  expect(mark.getAttribute('aria-label')).toContain('Status unavailable');
});

it('starts multiple accounts expanded and lets a keyboard user collapse them while the urgent state remains visible', () => {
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
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="settings-list-accounts-microsoft-toggle"]')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(host.querySelector('a[href*="two%40example.com"]')).not.toBeNull();
  toggle.focus();
  act(() => toggle.click());
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
  expect(host.querySelector('a[href*="two%40example.com"]')).toBeNull();
  expect(toggle.textContent).toContain('2 accounts');
  expect(toggle.textContent).toContain('Sign-in needed');
  expect(host.querySelector(`#${toggle.getAttribute('aria-controls')}`)).not.toBeNull();
});

it('keeps a deep-linked account selected across collapse and reopen', () => {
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
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="settings-list-accounts-microsoft-toggle"]')!;
  const selected = host.querySelector<HTMLAnchorElement>('a[aria-current="page"]')!;
  expect(selected.getAttribute('href')).toContain(encodeURIComponent(key));
  act(() => toggle.click());
  expect(host.querySelector<HTMLAnchorElement>('a[aria-current="page"]')?.getAttribute('href')).toBe(
    '/settings/microsoft',
  );
  act(() => toggle.click());
  expect(host.querySelector<HTMLAnchorElement>('a[aria-current="page"]')?.getAttribute('href')).toContain(
    encodeURIComponent(key),
  );
});

it('groups one iCloud account with Messages on this Mac in the Settings index', () => {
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
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="settings-list-accounts-apple-toggle"]')!;
  expect(toggle.textContent).toContain('2 accounts');
  expect(host.querySelectorAll('.settings-list__row--account a')).toHaveLength(3);
  act(() => toggle.click());
  expect(host.querySelectorAll('.settings-list__row--account a')).toHaveLength(1);
});

it('keeps a sync-reported lost sign-in visible when accounts collapse', () => {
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
  const toggle = host.querySelector<HTMLButtonElement>('[data-testid="settings-list-accounts-microsoft-toggle"]')!;
  act(() => toggle.click());
  expect(toggle.textContent).toContain('Sign-in needed');
});

// Value: protects=Repair sign-ins is offered with the count beside the accounts, and each account keeps its own way to
// Reconnect (add-browser-session-sources D17); fails_when=the action or its count is missing, or an account row goes;
// why_new=task 3.14; seam=none
it('offers Repair sign-ins with the count, and each account still opens its page with Reconnect', () => {
  // Spec: scenario "Repair is offered with a count".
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
  const candidates = [
    {
      account: { provider: 'google', accountKey: 'ada@example.com' },
      label: 'ada@example.com',
      state: 'sign-in-needed',
    },
    {
      account: { provider: 'google', accountKey: 'carol@example.com' },
      label: 'carol@example.com',
      state: 'sign-in-needed',
    },
    { account: { provider: 'slack', accountKey: 'slack:T1:U1' }, label: 'Team', state: 'sign-in-again' },
  ] as const;
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(SettingsList, {
          current: 'google',
          brands: needing,
          repair: { candidates, progress: null, onStart: () => undefined },
        }),
      ),
    ),
  );
  expect(host.querySelector('[data-testid="repair-sign-ins-start"]')?.textContent).toBe('Repair sign-ins (3)');
  const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
  for (const key of ['ada@example.com', 'carol@example.com', 'slack:T1:U1'])
    expect(
      hrefs.some((href) => href?.endsWith(`?account=${encodeURIComponent(`key:${key}`)}`)),
      key,
    ).toBe(true);
  expect(host.textContent).toContain('Sign-in needed');
});
