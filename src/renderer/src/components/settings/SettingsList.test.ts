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
  { id: 'apple-calendar', status: 'permission-denied' },
  { id: 'imessage', status: 'connected' },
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
  expect(host.querySelector('[data-testid="settings-summary-apple"]')?.textContent).toBe('Calendar access needed');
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
        { id: 'two', key: 'second@example.com', label: 'Second', count: 0, state: 'scope-missing' },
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
