// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { InboxDoneButton, InboxQuickActions } from './InboxQuickActions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const button = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-row-more"]')!;
const items = () => [...document.querySelectorAll<HTMLElement>('.inbox-row-menu [role="menuitem"]')];
const label = (item: HTMLElement) =>
  [...item.childNodes]
    .filter((node) => node.nodeType === Node.TEXT_NODE)
    .map((node) => node.textContent)
    .join('')
    .trim();

async function show(props: Partial<React.ComponentProps<typeof InboxQuickActions>>) {
  await act(async () => root.render(React.createElement(InboxQuickActions, { rowName: 'Budget review', ...props })));
}
async function open() {
  await act(async () => {
    button().focus();
    button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
}

// Value: protects=inbox-attention "Each Prioritized row has quick actions": the menu offers View Contact, the read
// action and Mute conversation in that order, and never Done for now (Done is a button on the row); fails_when=the
// menu still offers Done for now, or the order changes; why_new=add-inbox-priorities 6.2; seam=none
it('offers the applicable actions in order, never Done for now, and calls the selected action once', async () => {
  const contact = vi.fn(),
    toggle = vi.fn(),
    star = vi.fn(),
    done = vi.fn(),
    mute = vi.fn();
  await show({
    contact,
    read: { unread: true, toggle },
    star: React.createElement('button', { onClick: star }, 'Star'),
    attention: { done, mute },
  });
  expect(button().getAttribute('aria-label')).toBe('More for Budget review');
  expect(items()).toHaveLength(0);
  await open();
  expect(items().map(label)).toEqual(['View Contact', 'Mark as read', 'Mute conversation']);
  expect(document.querySelector('[data-testid="inbox-quick-done"]')).toBeNull();
  expect(document.querySelectorAll('.inbox-row-menu [role="separator"]')).toHaveLength(1);
  await act(async () => items()[2]!.click());
  expect(mute).toHaveBeenCalledOnce();
  for (const other of [contact, toggle, star, done]) expect(other).not.toHaveBeenCalled();
});

it('omits unavailable entries and keeps the mute reason keyboard accessible', async () => {
  const mute = vi.fn();
  await show({ attention: { mute, muteUnavailableReason: 'This conversation has no rules.' } });
  await open();
  expect(items().map(label)).toEqual(['Mute conversation']);
  expect(items()[0]?.getAttribute('aria-description')).toBe('This conversation has no rules.');
  await act(async () => items()[0]!.click());
  expect(mute).not.toHaveBeenCalled();
  expect(items()).toHaveLength(1);
});

it('returns focus to More when Escape dismisses the menu', async () => {
  await show({ read: { unread: false, toggle: vi.fn() } });
  await open();
  expect(items().map(label)).toEqual(['Mark as unread']);
  await act(async () => items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(items()).toHaveLength(0);
  expect(document.activeElement).toBe(button());
});

it('gives focus to the list when the selected action removes the row', async () => {
  function List() {
    const [visible, setVisible] = React.useState(true);
    return React.createElement(
      'ol',
      { tabIndex: -1 },
      visible
        ? React.createElement(
            'li',
            null,
            React.createElement(InboxQuickActions, {
              rowName: 'Waiting conversation',
              attention: { mute: () => setVisible(false) },
            }),
          )
        : null,
    );
  }
  await act(async () => root.render(React.createElement(List)));
  await open();
  await act(async () => items()[0]!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(button()).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('ol'));
});

// Value: protects=an open More menu keeps the row's star and More in sight after the pointer leaves the row (inbox.css
// shows them while `.inbox-row__actions[data-menu-open]`; manuscript-design-system "More under the pointer and open");
// fails_when=the actions do not say that their menu is open, so the at-rest rule hides More under its own menu;
// why_new=unify-inbox-stars 4.4; seam=none
it('marks the row actions open while the More menu is open', async () => {
  await show({ read: { unread: false, toggle: vi.fn() }, star: React.createElement('button', null, 'Star') });
  const actions = () => host.querySelector<HTMLElement>('.inbox-row__actions')!;
  expect(actions().hasAttribute('data-menu-open')).toBe(false);
  await open();
  expect(actions().hasAttribute('data-menu-open')).toBe(true);
  expect(button().getAttribute('data-state')).toBe('open');
  // More stays shown until it has focus back: a hidden More could not take it.
  const shownOnFocus: boolean[] = [];
  button().addEventListener('focus', () => shownOnFocus.push(actions().hasAttribute('data-menu-open')));
  await act(async () => items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(document.activeElement).toBe(button());
  expect(shownOnFocus).toEqual([true]);
  expect(actions().hasAttribute('data-menu-open')).toBe(false);
});

// Value: protects=every way the menu closes clears the open mark, so a row never keeps its controls and its 60px space
// after the menu is gone, and the mark stays until the close is complete; fails_when=a close by a pointer outside the
// menu or by choosing an item leaves `data-menu-open` set; why_new=group 4 fix round 1 (review minor 5); seam=none
it.each(['choose an item with the pointer', 'press outside the menu'] as const)(
  'clears the open mark when the menu closes: %s',
  async (how) => {
    const toggle = vi.fn();
    await show({ read: { unread: true, toggle }, star: React.createElement('button', null, 'Star') });
    const actions = () => host.querySelector<HTMLElement>('.inbox-row__actions')!;
    await act(async () => {
      button().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    });
    expect(items()).toHaveLength(1);
    expect(actions().hasAttribute('data-menu-open')).toBe(true);
    // Radix listens for a press outside one tick after the menu opens.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    const shownOnFocus: boolean[] = [];
    button().addEventListener('focus', () => shownOnFocus.push(actions().hasAttribute('data-menu-open')));
    if (how === 'choose an item with the pointer') await act(async () => items()[0]!.click());
    else
      await act(async () => {
        document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
      });
    expect(items()).toHaveLength(0);
    // Radix gives focus back a tick after the menu unmounts; the mark goes a tick later.
    for (let tick = 0; tick < 5 && actions().hasAttribute('data-menu-open'); tick++)
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(actions().hasAttribute('data-menu-open')).toBe(false);
    // A chosen item gives focus back to More while it still shows; a press outside leaves focus where it went.
    expect(shownOnFocus).toEqual(how === 'choose an item with the pointer' ? [true] : []);
    expect(toggle).toHaveBeenCalledTimes(how === 'choose an item with the pointer' ? 1 : 0);
  },
);

// ─── Done for now on the row (add-inbox-priorities 6.2) ─────────────────────────────────────────────────────────────
const doneButton = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-row-done"]');

// Value: protects=inbox-attention "Each Prioritized row has quick actions": the Done button names its row, its help
// text says the conversation leaves the list and counts as done, and it is a native button, so Enter and Space
// activate it; fails_when=the name does not identify the row, the help text is missing or wrong, or the control is not
// a native button; why_new=add-inbox-priorities 6.2; seam=none
it('draws Done for now as a native icon button that names its row and says what Done does', async () => {
  const onDone = vi.fn();
  await act(async () =>
    root.render(React.createElement(InboxDoneButton, { rowName: 'Anna Lopez, Budget review notes', onDone })),
  );
  const done = doneButton()!;
  expect(done.tagName).toBe('BUTTON');
  expect(done.type).toBe('button');
  expect(done.disabled).toBe(false);
  expect(done.getAttribute('aria-label')).toBe('Done for now: Anna Lopez, Budget review notes');
  expect(done.getAttribute('aria-description')).toBe('The conversation leaves the list and counts as done.');
  expect(done.getAttribute('title')).toBe('Done for now · The conversation leaves the list and counts as done.');
  expect(done.querySelector('.brief-icon')?.textContent).toBe('check');
  expect(done.classList.contains('inbox-row__done')).toBe(true);
  await act(async () => done.click());
  expect(onDone).toHaveBeenCalledOnce();
});

// Value: protects=scenario "Done from the keyboard": after Done removes the row, focus moves to a stable list target
// and never falls to the body; fails_when=focus stays on the removed button (the body); why_new=add-inbox-priorities
// 6.2; seam=none
it('gives focus to the list when Done removes the row', async () => {
  function List() {
    const [visible, setVisible] = React.useState(true);
    return React.createElement(
      'ol',
      { tabIndex: -1 },
      visible
        ? React.createElement(
            'li',
            null,
            React.createElement(InboxDoneButton, { rowName: 'Waiting conversation', onDone: () => setVisible(false) }),
          )
        : null,
    );
  }
  await act(async () => root.render(React.createElement(List)));
  act(() => doneButton()!.focus());
  expect(document.activeElement).toBe(doneButton());
  await act(async () => doneButton()!.click());
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(doneButton()).toBeNull();
  expect(document.activeElement).toBe(host.querySelector('ol'));
});
