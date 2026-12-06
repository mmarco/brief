// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import type { InboxView } from '../../../../shared/web/inboxConversations';
import type { InboxCountKey } from '../../lib/useInboxFilterCounts';
import { INBOX_VIEW_OPTIONS, inboxViewPath } from '../../lib/inboxViews';
import { InboxViewMenu } from './InboxViewMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
let counts: Partial<Record<InboxCountKey, number | null>>;
let lastState: unknown;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  counts = {};
  lastState = undefined;
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function Where(): JSX.Element {
  const location = useLocation();
  lastState = location.state;
  return React.createElement('span', { 'data-testid': 'where' }, `${location.pathname}${location.search}`);
}

async function render(view: InboxView, path: string): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { key: path, initialEntries: [path] },
        React.createElement(InboxViewMenu, { view, count: (key: InboxCountKey) => counts[key] ?? null }),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '*', element: React.createElement(Where) }),
        ),
      ),
    ),
  );
}
const trigger = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-view"]')!;
const where = () => host.querySelector('[data-testid="where"]')!.textContent;
async function openMenu(): Promise<HTMLElement[]> {
  await act(async () => trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
}
const labels = (items: HTMLElement[]) => items.map((o) => o.querySelector('.inbox-menu__label')?.textContent);
const checked = (items: HTMLElement[]) =>
  items.find((o) => o.getAttribute('aria-checked') === 'true')?.querySelector('.inbox-menu__label')?.textContent;

// Value: protects=the View selector names the open view and lists the three views in the spec order with All checked,
// and no Unread or Starred entry (inbox-filters "Inbox views open from the toolbar", "Menu order and check");
// fails_when=the trigger names another view, an item is missing, out of order or Unread or Starred is listed, or the
// menu offers Prioritized / Standard; why_new=compact-inbox-density 1.2, move-unread-starred-to-filters 3.4
it('names the open view and lists the three views in order, with All checked', async () => {
  await render('all', '/inbox');
  expect(trigger().querySelector('.brief-inbox__view-label')?.textContent).toBe('All');
  expect(trigger().getAttribute('aria-label')).toBe('Inbox views: All');
  const items = await openMenu();
  expect(items).toHaveLength(3);
  expect(labels(items)).toEqual(['All', 'Threads', 'Drafts & Sent']);
  expect(checked(items)).toBe('All');
  const names = items.map((o) => `${o.getAttribute('aria-label')} ${o.textContent}`);
  expect(names.some((name) => /Prioritized|Standard/.test(name))).toBe(false);
});

// Value: protects=each option shows its own count with an accessible unit, and zero or pending shows no number
// (spec "Counts"); fails_when=Threads shows no number, a zero or pending count shows 0, or the name lacks the count;
// why_new=compact-inbox-density 1.2, move-unread-starred-to-filters 3.4
it('shows each count with its accessible name, and no number for zero or pending', async () => {
  counts = { unread: 8, threadsWithNewReplies: 2, starred: 3, drafts: 1 };
  await render('all', '/inbox');
  let items = await openMenu();
  expect(items[0]!.querySelector('.inbox-menu__count')).toBeNull();
  expect(items[0]!.getAttribute('aria-label')).toBe('All');
  expect(items[1]!.querySelector('.inbox-menu__count')?.textContent).toBe('2');
  expect(items[1]!.getAttribute('aria-label')).toBe('Threads, 2 with new replies');
  expect(items[2]!.getAttribute('aria-label')).toBe('Drafts & Sent, 1 draft');
  counts = { threadsWithNewReplies: 0, drafts: null };
  await render('all', '/inbox');
  items = await openMenu();
  expect(items[1]!.querySelector('.inbox-menu__count')).toBeNull();
  expect(items[1]!.getAttribute('aria-label')).toBe('Threads');
  expect(items[2]!.querySelector('.inbox-menu__count')).toBeNull();
  expect(items[2]!.getAttribute('aria-label')).toBe('Drafts & Sent');
});

// Value: protects=All is marked in every filter state of All, and the trigger names All (inbox-filters "All SHALL be
// marked in every filter state of All"); fails_when=Unread or Starred on checks nothing or names another view;
// why_new=move-unread-starred-to-filters 3.4
it('checks All with Unread or Starred on', async () => {
  for (const [view, path] of [
    ['unread', '/inbox/unread'],
    ['starred', '/inbox/starred'],
    ['starred', '/inbox/starred?unread=1'],
  ] as const) {
    await render(view, path);
    expect(trigger().getAttribute('aria-label')).toBe('Inbox views: All');
    expect(checked(await openMenu())).toBe('All');
  }
});

// Value: protects=Drafts & Sent is the place of both Drafts and Sent (spec "Drafts & Sent SHALL be marked while Drafts
// or Sent is open"); fails_when=Sent checks nothing or the trigger reads Sent; why_new=compact-inbox-density 1.2
it('checks Drafts & Sent on Sent and names it on the trigger', async () => {
  await render('sent', '/inbox/sent');
  expect(trigger().querySelector('.brief-inbox__view-label')?.textContent).toBe('Drafts & Sent');
  expect(trigger().getAttribute('aria-label')).toBe('Inbox views: Drafts & Sent');
  expect(checked(await openMenu())).toBe('Drafts & Sent');
});

// Value: protects=each option opens the address that inboxViewPath gives, with the list-visit state, so the People
// and Attachments filters carry between All and Unread only (D2); fails_when=an option opens another address, drops
// the carried filters, keeps them on Starred, or opens without the list visit; why_new=compact-inbox-density 1.2
it('opens each view at the inboxViewPath address with the list-visit state', async () => {
  const from = '/inbox?contact=c1&attachments=1';
  for (const [index, option] of INBOX_VIEW_OPTIONS.entries()) {
    await render('all', from);
    const items = await openMenu();
    await act(async () => items[index]!.click());
    if (option.view === 'all') {
      // The open view chosen again opens nothing new.
      expect(where()).toBe(from);
      continue;
    }
    expect(where()).toBe(inboxViewPath(option.view, 'all', '?contact=c1&attachments=1'));
    expect(lastState).toEqual({ listVisit: true, focusList: true });
  }
  // From Starred, Threads opens with no filter of All's Filters row.
  await render('starred', '/inbox/starred?unread=1');
  const items = await openMenu();
  await act(async () => items[1]!.click());
  expect(where()).toBe('/inbox/threads');
});
