// @vitest-environment jsdom
import React, { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxSort } from '../../../../shared/web/inboxConversations';
import { InboxSortMenu, inboxListSort } from './InboxSortMenu';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement, root: Root;
let onChoose: ReturnType<typeof vi.fn>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  onChoose = vi.fn();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
async function render(view: 'all' | 'unread', sort: InboxSort) {
  await act(async () => root.render(React.createElement(InboxSortMenu, { view, sort, onChoose })));
}
const trigger = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-sort"]')!;
async function openMenu() {
  await act(async () => trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
}
const labels = (options: HTMLElement[]) => options.map((o) => o.querySelector('.inbox-menu__label')?.textContent);
const checked = (options: HTMLElement[]) =>
  options.find((o) => o.getAttribute('aria-checked') === 'true')?.querySelector('.inbox-menu__label')?.textContent;

const optionNamed = (options: HTMLElement[], label: string) =>
  options.find((o) => o.querySelector('.inbox-menu__label')?.textContent === label)!;
const icons = (el: Element) => [...el.querySelectorAll('.brief-icon')].map((i) => i.textContent);

// Value: protects=the Sort button names the current option with its short label and All offers the three orders
// (inbox-filters "All and Unread lists can be sorted"); fails_when=the trigger reads only "Sort" or the old "first"
// labels, an option is missing, or the menu is a native select; why_new=harmonize-inbox-view-controls 7.1, labels
// from compact-inbox-density-and-controls D7
it('names the current option and offers Newest, Oldest and Unread on All', async () => {
  await render('all', 'oldest');
  // An icon button: no label text, and the name and tooltip say the order.
  expect(trigger().textContent).toBe('swap_vert');
  expect(trigger().getAttribute('aria-label')).toBe('Sort: Oldest');
  expect(trigger().title).toBe('Sort: Oldest');
  const options = await openMenu();
  expect(labels(options)).toEqual(['Newest', 'Oldest', 'Unread']);
  expect(checked(options)).toBe('Oldest');
  expect(host.querySelector('select')).toBeNull();
});

// Value: protects=the trigger carries only its label and a chevron, and each menu row leads with its order's icon
// (compact-inbox-density-and-controls D7); fails_when=the trigger keeps the leading sort icon or a row loses its icon;
// why_new=compact-inbox-density-and-controls 2.1
it('shows only the sort icon on the trigger and gives each menu row a leading icon', async () => {
  await render('all', 'newest');
  expect(trigger().getAttribute('aria-label')).toBe('Sort: Newest');
  expect(icons(trigger())).toEqual(['swap_vert']);
  const options = await openMenu();
  expect(options.map((o) => icons(o))).toEqual([['arrow_downward'], ['arrow_upward'], ['mark_email_unread']]);
});

// Value: protects=Unread never offers the Unread order, and a saved Unread order reads Newest there (spec "Saved
// Unread first on Unread"); fails_when=Unread offers the Unread order or its trigger names the saved All order;
// why_new=harmonize-inbox-view-controls 7.1
it('leaves the Unread order out on Unread and names Newest for a saved Unread order', async () => {
  await render('unread', 'unread');
  expect(trigger().getAttribute('aria-label')).toBe('Sort: Newest');
  const options = await openMenu();
  expect(labels(options)).toEqual(['Newest', 'Oldest']);
  expect(checked(options)).toBe('Newest');
});

// Value: protects=a choice reaches the page as the order value; fails_when=the menu sends a label or nothing;
// why_new=harmonize-inbox-view-controls 7.1
it('sends the chosen order', async () => {
  await render('all', 'newest');
  const options = await openMenu();
  await act(async () => optionNamed(options, 'Unread').click());
  expect(onChoose).toHaveBeenCalledWith('unread');
});

// Value: protects=re-choosing the checked option saves nothing, so a saved Unread order survives Newest chosen again
// on Unread (spec "Saved Unread first on Unread": All keeps it); fails_when=Radix's repeat onValueChange saves
// `newest` over the saved Unread order; why_new=harmonize-inbox-view-controls 7.1 fix round 1
it('sends nothing when the checked option is chosen again', async () => {
  await render('unread', 'unread');
  const options = await openMenu();
  await act(async () => optionNamed(options, 'Newest').click());
  expect(onChoose).toHaveBeenCalledTimes(0);
});

// Value: protects=the order a list requests: Unread reads Newest first for a saved Unread first, All keeps it
// (design D4); fails_when=Unread sends `unread`, which main refuses with `unread: true`; why_new=harmonize 7.1
it('maps a saved order to the order each list requests', () => {
  expect(inboxListSort('all', 'unread')).toBe('unread');
  expect(inboxListSort('unread', 'unread')).toBe('newest');
  expect(inboxListSort('unread', 'oldest')).toBe('oldest');
  expect(inboxListSort('all', 'newest')).toBe('newest');
});

it('records an explicit choice of the displayed default on All', async () => {
  await render('all', 'newest');
  const options = await openMenu();
  await act(async () => optionNamed(options, 'Newest').click());
  expect(onChoose).toHaveBeenCalledWith('newest');
});
