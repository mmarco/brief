// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { ContentPage, LegacyCardRedirect } from './ContentPage.js';
import { setBriefForTests } from '../lib/brief.js';

vi.mock('./ContentBrowserPage.js', () => ({
  ContentBrowserPage: () => React.createElement('main', { 'data-page': 'records' }),
}));
vi.mock('./AppleSourceCardsPage.js', () => ({
  AppleSourceCardsPage: () => React.createElement('main', { 'data-page': 'apple' }),
}));
vi.mock('./GoogleSourceCardsPage.js', () => ({
  GoogleSourceCardsPage: () => React.createElement('main', { 'data-page': 'google' }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
});

function Probe(): JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  return React.createElement(
    React.Fragment,
    null,
    React.createElement('output', { 'data-testid': 'location' }, location.pathname + location.search),
    React.createElement('button', { onClick: () => navigate(-1) }, 'Back'),
    React.createElement(
      'button',
      {
        'data-testid': 'next-account',
        onClick: () => navigate('/content?scopeBrand=google&scopeAccount=key%3Apersonal&tab=google-cards'),
      },
      'Next account',
    ),
  );
}

async function mount(path: string): Promise<void> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [path] },
        React.createElement(Probe),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/content', element: React.createElement(ContentPage) }),
          React.createElement(Route, {
            path: '/apple-contacts',
            element: React.createElement(LegacyCardRedirect, { tab: 'apple-cards' }),
          }),
          React.createElement(Route, {
            path: '/google-contacts',
            element: React.createElement(LegacyCardRedirect, { tab: 'google-cards' }),
          }),
        ),
      ),
    );
  });
}

it('mounts one URL-selected data owner and restores Records on Back', async () => {
  await mount('/content?source=gmail');
  expect(host.querySelector('[data-page]')?.getAttribute('data-page')).toBe('records');
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[role="tab"][data-state="inactive"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  });
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe('/content?tab=apple-cards');
  expect(host.querySelectorAll('[data-page]')).toHaveLength(1);
  expect(host.querySelector('[data-page]')?.getAttribute('data-page')).toBe('apple');
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button:not([role="tab"])')?.click();
  });
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe('/content?source=gmail');
  expect(host.querySelector('[data-page]')?.getAttribute('data-page')).toBe('records');
});

it('replaces a legacy Google card URL while preserving account and record', async () => {
  await mount('/google-contacts?account=work%40example.com&record=people%2Fabc');
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe(
    '/content?account=work%40example.com&record=people%2Fabc&tab=google-cards',
  );
  expect(host.querySelector('[data-page]')?.getAttribute('data-page')).toBe('google');
});

it('keeps an exact account scope while changing Content tabs and returning', async () => {
  setBriefForTests({
    readAccountContent: async () => ({
      state: 'missing',
      accounts: [],
      members: [],
      sources: [],
      cards: [],
      summaries: [],
      total: 0,
      page: { rows: [], nextCursor: null },
    }),
  });
  await mount('/content?scopeBrand=google&scopeAccount=key%3Awork-id&source=gmail');
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>('[role="tab"][data-state="inactive"]')
      ?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  });
  expect(host.querySelector('[data-testid="location"]')?.textContent).toContain('scopeAccount=key%3Awork-id');
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button:not([role="tab"])')?.click();
  });
  expect(host.querySelector('[data-testid="location"]')?.textContent).toBe(
    '/content?scopeBrand=google&scopeAccount=key%3Awork-id&source=gmail',
  );
});

it('does not mount cards for a partial account key', async () => {
  setBriefForTests({
    readAccountContent: async () => ({
      state: 'missing',
      accounts: [],
      members: [],
      sources: [],
      cards: [],
      summaries: [],
      total: 0,
      page: { rows: [], nextCursor: null },
    }),
  });
  await mount('/content?scopeBrand=google&scopeAccount=partial&tab=google-cards');
  await act(async () => {});
  expect(host.querySelector('[data-page="google"]')).toBeNull();
  expect(host.textContent).toContain('not available');
});

it('clears a failed scoped card read when the account identity changes', async () => {
  const read = vi.fn(async ({ key }: { key: string }) => {
    if (key === 'key:work') throw new Error('read failed');
    return {
      state: 'available' as const,
      accounts: [{ key, label: 'Personal' }],
      members: [{ source: 'google-contacts' as const, accountId: 'personal' }],
      sources: [],
      cards: [{ source: 'google-contacts' as const, accountId: 'personal' }],
      summaries: [],
      total: 0,
      page: { rows: [], nextCursor: null },
    };
  });
  setBriefForTests({ readAccountContent: read });
  await mount('/content?scopeBrand=google&scopeAccount=key%3Awork&tab=google-cards');
  await act(async () => {});
  expect(host.textContent).toContain('Account cards are unavailable');
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="next-account"]')?.click());
  await act(async () => {});
  expect(read).toHaveBeenCalledWith(expect.objectContaining({ key: 'key:personal' }));
  expect(host.querySelector('[data-page="google"]')).not.toBeNull();
  expect(host.textContent).not.toContain('Account cards are unavailable');
});
