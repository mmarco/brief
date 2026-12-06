// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const choice = vi.hoisted(() => ({
  value: {
    choice: { kind: 'all' },
    setChoice: vi.fn(),
    error: null,
    loaded: true as boolean,
  },
}));
const counts = vi.hoisted(() => ({
  value: { unread: 5 as number | null, threadsWithNewReplies: 2, starred: 0, drafts: null as number | null },
  /** The per-account count rows: the Inbox's accounts, by source. */
  rows: [] as Array<{ source: string; accountId: string }> | null,
}));
vi.mock('../../lib/inboxChoice', () => ({ useInboxChoice: () => choice.value }));
vi.mock('../../lib/useInboxFilterCounts', () => ({
  useInboxFilterCounts: () => ({
    rows: counts.rows,
    error: false,
    sum: (_c: unknown, key: keyof typeof counts.value) => counts.value[key] ?? null,
  }),
}));
const { InboxNav } = await import('./InboxNav');

function Where(): JSX.Element {
  const location = useLocation();
  return React.createElement('span', { 'data-testid': 'where' }, `${location.pathname}${location.search}`);
}

let host: HTMLDivElement;
let root: Root;
const onNavigate = vi.fn();

async function mount(path: string): Promise<void> {
  await act(async () =>
    root.render(
      // key: a new path is a new router (MemoryRouter reads initialEntries only once).
      React.createElement(
        MemoryRouter,
        { key: path, initialEntries: [path] },
        React.createElement(InboxNav, { onNavigate }),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '*', element: React.createElement(Where) }),
        ),
      ),
    ),
  );
}
const links = (): HTMLAnchorElement[] => [...host.querySelectorAll<HTMLAnchorElement>('a')];
const inbox = (): HTMLAnchorElement => host.querySelector<HTMLAnchorElement>('a.sidebar__inbox-link')!;
const unread = (): Element | null => inbox().querySelector('[data-testid="sidebar-inbox-unread"]');
const where = (): string | null | undefined => host.querySelector('[data-testid="where"]')?.textContent;

beforeEach(() => {
  choice.value.loaded = true;
  counts.value = { unread: 5, threadsWithNewReplies: 2, starred: 0, drafts: null };
  counts.rows = [];
  vi.clearAllMocks();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

// Value: protects=the sidebar shows Inbox as one destination, with no disclosure and no view links (inbox-filters
// "Inbox views open from the toolbar"); fails_when=a view link or the disclosure returns; why_new=compact-inbox-density
// 1.3
it('shows one Inbox link, with no disclosure and no view links', async () => {
  counts.rows = [{ source: 'gmail', accountId: 'G' }];
  await mount('/inbox');
  expect(links().map((a) => a.querySelector('.sidebar__inbox-label')?.textContent ?? a.textContent)).toEqual(['Inbox']);
  expect(links().map((a) => a.getAttribute('href'))).toEqual(['/inbox']);
  expect(host.querySelector('.sidebar__disclosure')).toBeNull();
  expect(host.querySelector('#sidebar-inbox-filters, .sidebar__filters, .sidebar__filter')).toBeNull();
  expect(host.querySelector('button')).toBeNull();
});

// Value: protects=Inbox carries the unread count in every Inbox view and elsewhere (spec "Counts"); fails_when=the
// count moves away from Inbox on a view or its accessible unit is lost; why_new=compact-inbox-density 1.3
it('shows the unread count on Inbox in every Inbox view', async () => {
  for (const path of ['/inbox', '/inbox/unread', '/inbox/threads', '/inbox/starred', '/inbox/drafts', '/today']) {
    await mount(path);
    expect(unread()?.textContent).toBe('5, 5 unread');
  }
});

it('shows no number on Inbox for a zero, unavailable or not yet loaded count', async () => {
  counts.value.unread = 0;
  await mount('/inbox');
  expect(unread()).toBeNull();
  expect(host.querySelector('.sidebar__count')).toBeNull();
  counts.value.unread = null;
  await mount('/inbox/unread');
  expect(unread()).toBeNull();
  // Before the saved read lands the provider holds All sources; its sum must never show under another choice.
  counts.value.unread = 5;
  choice.value.loaded = false;
  await mount('/inbox');
  expect(unread()).toBeNull();
  choice.value.loaded = true;
  await mount('/inbox');
  expect(unread()?.textContent).toBe('5, 5 unread');
});

// Value: protects=the "you are here" rule stays on Inbox in every Inbox view, since the sidebar has no child to carry
// it (D2); fails_when=Inbox loses the current-place class on Starred, or a non-Inbox route marks it;
// why_new=compact-inbox-density 1.3
it('marks Inbox as the current place in every Inbox view', async () => {
  for (const path of ['/inbox', '/inbox/unread', '/inbox/starred', '/inbox/sent?source=gmail']) {
    await mount(path);
    expect(inbox().classList.contains('active')).toBe(true);
    expect(inbox().getAttribute('aria-current')).toBe('page');
    expect(links().filter((a) => a.hasAttribute('aria-current'))).toHaveLength(1);
    expect(host.querySelector('.sidebar__inbox')?.classList.contains('sidebar__inbox--parent')).toBe(false);
  }
  await mount('/today');
  expect(links().filter((a) => a.classList.contains('active'))).toEqual([]);
  expect(inbox().hasAttribute('aria-current')).toBe(false);
});

// Value: protects=choosing Inbox opens All and calls onNavigate (spec "Open Inbox from the sidebar"); fails_when=Inbox
// opens another view or the sheet stays open; why_new=compact-inbox-density 1.3
it('opens All from Inbox and calls onNavigate', async () => {
  await mount('/inbox/starred');
  await act(async () => inbox().click());
  expect(where()).toBe('/inbox');
  expect(onNavigate).toHaveBeenCalledTimes(1);
});

// Value: protects=Inbox carries the People and Attachments filters from Unread to All and drops them from the other
// views (harmonize-inbox-view-controls D10); fails_when=a move from Unread to All loses the Contact or Starred keeps
// it; why_new=8.5, kept by compact-inbox-density 1.3
it('carries the People and Attachments filters to All only from All and Unread', async () => {
  await mount('/inbox/unread?only=email&contact=c1&attachments=1');
  expect(inbox().getAttribute('href')).toBe('/inbox?contact=c1&attachments=1');
  await mount('/inbox/starred?contact=c1');
  expect(inbox().getAttribute('href')).toBe('/inbox');
  await mount('/inbox/threads?attachments=1');
  expect(inbox().getAttribute('href')).toBe('/inbox');
});
