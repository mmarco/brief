// @vitest-environment jsdom
/** The Inbox Filters row (harmonize-inbox-view-controls D2, D11; inbox-filters "The Filters row holds the Inbox filters"). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { activeFilterCount, type InboxSourceChoice } from '../../../../shared/web/inboxConversations';
import { InboxFiltersRow } from './InboxFiltersRow';
import { brief, setBriefForTests } from '../../lib/brief.js';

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
const render = (choice: InboxSourceChoice, onClear = vi.fn()) =>
  act(async () =>
    root.render(
      React.createElement(InboxFiltersRow, {
        active: choice.kind !== 'all',
        onClear,
      }),
    ),
  );
const clear = () =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.getAttribute('aria-label') === 'Clear filters',
  ) ?? null;

// Value: protects=an unfiltered list shows no active treatment and no Clear filters; fails_when=All sources reads as a
// filter; why_new=harmonize-inbox-view-controls 3.2
it('shows All sources as inactive with no Clear filters', async () => {
  await render({ kind: 'all' });
  expect(host.querySelector('[data-testid="inbox-filters-row"]')).not.toBeNull();
  expect(clear()).toBeNull();
});

// Value: protects=a narrowing source choice names its value with the active treatment and offers Clear filters;
// fails_when=Email only looks like All sources, or Clear filters is missing or does nothing; why_new=3.2
it('marks a narrowing choice active and clears through onClear', async () => {
  const onClear = vi.fn();
  await render({ kind: 'group', group: 'email' }, onClear);
  await act(async () => clear()!.click());
  expect(onClear).toHaveBeenCalledTimes(1);
});

// Value: protects=the Filters button's count names every narrowing filter; fails_when=All sources counts as 1 or a
// contact is not counted; why_new=3.2
it('counts the active filters', () => {
  expect(activeFilterCount({ kind: 'all' }, {})).toBe(0);
  expect(activeFilterCount({ kind: 'group', group: 'email' }, {})).toBe(1);
  expect(activeFilterCount({ kind: 'source', source: 'gmail', accountId: null }, {})).toBe(1);
  expect(activeFilterCount({ kind: 'group', group: 'email' }, { contactId: 'c1' })).toBe(2);
  expect(activeFilterCount({ kind: 'all' }, { attachments: true })).toBe(1);
});

const anna = { id: 'c-anna', displayName: 'Anna Lindqvist', avatarUri: null, lastInteractionAt: null, contentCount: 3 };
// The People popup holds a link (Attention settings…), so the row renders inside a router.
const renderPeople = (people: { contactId?: string; name?: string | null; onChoose?: ReturnType<typeof vi.fn> }) =>
  act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxFiltersRow, {
          onClear: vi.fn(),
          active: !!people.contactId,
          people: {
            ...(people.contactId ? { contactId: people.contactId } : {}),
            favorites: false,
            name: people.name ?? null,
            favoritesCount: null,
            onChoose: people.onChoose ?? vi.fn(),
          },
        }),
      ),
    ),
  );
const people = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-people"]');
const openPeople = async () => act(async () => people()!.click());
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 260)));
const option = (name: string) =>
  [...document.body.querySelectorAll<HTMLButtonElement>('[data-testid="inbox-people-option"]')].find(
    (b) => b.querySelector('.inbox-people__name')?.textContent === name,
  );

// Value: protects=the People trigger follows the source menu, names the chosen Contact with the active treatment, and
// is absent where People does not apply; fails_when=the trigger is drawn on Threads, Starred, Drafts or Sent, reads
// "People" with a Contact chosen, or a chosen Contact is not marked active; why_new=harmonize-inbox-view-controls 8.4
it('draws the People trigger first, naming the chosen Contact as an active filter', async () => {
  await render({ kind: 'all' });
  expect(people()).toBeNull();
  await renderPeople({});
  const row = host.querySelector('[data-testid="inbox-filters-row"]')!;
  expect([...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
    'People',
  ]);
  expect(people()!.textContent).toContain('People');
  expect(people()!.classList.contains('brief-inbox__filter--active')).toBe(false);
  await renderPeople({ contactId: 'c-anna', name: 'Anna Lindqvist' });
  expect(people()!.textContent).toContain('Anna Lindqvist');
  expect(people()!.getAttribute('aria-label')).toBe('People: Anna Lindqvist');
  expect(people()!.classList.contains('brief-inbox__filter--active')).toBe(true);
  expect(clear()).not.toBeNull();
});

// Value: protects=the picker searches Contacts by name through the Attention rules People search (listContactsPage)
// and chooses one, or clears the choice with Everyone; fails_when=the picker reads without the typed text, chooses
// nothing, or offers no way back to everyone; why_new=harmonize-inbox-view-controls 8.4, Everyone from
// compact-inbox-density-and-controls 3.4
it('searches Contacts by name and chooses one, or clears the choice', async () => {
  const listContactsPage = vi.fn(async (request: { query?: string }) => ({
    items: request.query === 'ann' ? [anna] : [],
    nextCursor: null,
  }));
  setBriefForTests({ ...brief(), listContactsPage });
  const onChoose = vi.fn();
  await renderPeople({ onChoose });
  await openPeople();
  const search = document.body.querySelector<HTMLInputElement>('input[aria-label="Search people"]')!;
  expect(search).not.toBeNull();
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    set.call(search, 'ann');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
  expect(listContactsPage).toHaveBeenLastCalledWith(expect.objectContaining({ query: 'ann', filter: 'all' }));
  await act(async () => option('Anna Lindqvist')!.click());
  expect(onChoose).toHaveBeenCalledWith({ kind: 'contact', id: 'c-anna', name: 'Anna Lindqvist' });
  // With a Contact chosen, the picker offers everyone again.
  await renderPeople({ contactId: 'c-anna', name: 'Anna Lindqvist', onChoose });
  await openPeople();
  await settle();
  await act(async () => option('Everyone')!.click());
  expect(onChoose).toHaveBeenLastCalledWith({ kind: 'everyone' });
});

const renderAttachments = (on: boolean, onToggle = vi.fn()) =>
  act(async () =>
    root.render(
      React.createElement(InboxFiltersRow, {
        onClear: vi.fn(),
        active: on,
        people: { favorites: false, name: null, favoritesCount: null, onChoose: vi.fn() },
        attachments: { on, onToggle },
      }),
    ),
  );
const attachments = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-attachments"]');

// Value: protects=the Attachments filter is a toggle after People (inbox-filters "The Filters row holds the Inbox
// filters"): pressed and in the active treatment while on, absent where it does not apply; fails_when=the toggle is
// drawn on Threads, Starred, Drafts or Sent, is not a pressed button, keeps the inactive look while on, or a press does
// not reach the page; why_new=harmonize-inbox-view-controls 9.2
it('draws the Attachments toggle after People, pressed and active while on', async () => {
  await render({ kind: 'all' });
  expect(attachments()).toBeNull();
  const onToggle = vi.fn();
  await renderAttachments(false, onToggle);
  const row = host.querySelector('[data-testid="inbox-filters-row"]')!;
  expect([...row.querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
    'People',
    'Attached',
  ]);
  expect(attachments()!.getAttribute('aria-pressed')).toBe('false');
  expect(attachments()!.classList.contains('brief-inbox__filter')).toBe(true);
  expect(attachments()!.classList.contains('brief-inbox__filter--active')).toBe(false);
  expect(clear()).toBeNull();
  await act(async () => attachments()!.click());
  expect(onToggle).toHaveBeenCalledTimes(1);
  await renderAttachments(true, onToggle);
  expect(attachments()!.getAttribute('aria-pressed')).toBe('true');
  expect(attachments()!.textContent).toContain('Attached');
  expect(attachments()!.classList.contains('brief-inbox__filter--active')).toBe(true);
  expect(clear()).not.toBeNull();
  await act(async () => attachments()!.click());
  expect(onToggle).toHaveBeenCalledTimes(2);
});

// Value: protects=Clear filters is the row's last control and takes the class that pushes it to the row's end, and it
// is absent while no filter narrows the list (inbox-filters "The Filters row holds the Inbox filters"); fails_when=a
// filter follows Clear filters, Clear filters sits beside the filters, or it shows with no active filter;
// why_new=compact-inbox-density-and-controls 2.2
it('puts Clear filters last, at the end of the row, only while a filter is active', async () => {
  await renderAttachments(true);
  const row = host.querySelector('[data-testid="inbox-filters-row"]')!;
  expect(row.querySelectorAll('button')[row.querySelectorAll('button').length - 1]).toBe(clear());
  expect(clear()!.classList.contains('brief-inbox__clear-filters')).toBe(true);
  await renderAttachments(false);
  expect(clear()).toBeNull();
  expect(row.querySelector('.brief-inbox__clear-filters')).toBeNull();
});

const renderAll = (
  state: {
    unread?: { on: boolean; onToggle?: () => void };
    starred?: { on: boolean; onToggle?: () => void };
    attachments?: boolean;
    onAttachments?: () => void;
  } = {},
) => {
  const starredOn = state.starred?.on === true;
  const reason = starredOn ? 'Not available with Starred' : undefined;
  return act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(InboxFiltersRow, {
          onClear: vi.fn(),
          active: !!(state.unread?.on || starredOn || state.attachments),
          ...(state.unread ? { unread: { onToggle: vi.fn(), ...state.unread } } : {}),
          ...(state.starred ? { starred: { onToggle: vi.fn(), ...state.starred } } : {}),
          people: {
            favorites: false,
            name: null,
            favoritesCount: null,
            onChoose: vi.fn(),
            ...(reason ? { unavailableReason: reason } : {}),
          },
          attachments: {
            on: state.attachments === true,
            onToggle: state.onAttachments ?? vi.fn(),
            ...(reason ? { unavailableReason: reason } : {}),
          },
        }),
      ),
    ),
  );
};
const unreadToggle = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-filter-unread"]');
const starredToggle = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-filter-starred"]');
const rowNames = () =>
  [...host.querySelector('[data-testid="inbox-filters-row"]')!.querySelectorAll('button')].map(
    (b) => b.getAttribute('data-testid') ?? b.getAttribute('aria-label') ?? b.textContent,
  );

// Value: protects=the Filters row order on All (inbox-filters "The Filters row holds the Inbox filters": Unread,
// Starred, People, Attachments, then Clear filters) and that the toggles are absent where they do not apply;
// fails_when=a toggle is drawn after People, Clear filters is not last, or Threads, Drafts and Sent get the toggles;
// why_new=move-unread-starred-to-filters 3.2
it('draws Unread and Starred before People and Attachments, and Clear filters last', async () => {
  await renderAll();
  expect(unreadToggle()).toBeNull();
  expect(starredToggle()).toBeNull();
  await renderAll({ unread: { on: true }, starred: { on: false } });
  expect(rowNames()).toEqual([
    'inbox-filter-unread',
    'inbox-filter-starred',
    'inbox-people',
    'inbox-attachments',
    'Clear filters',
  ]);
});

// Value: protects=each toggle is a pressed button with the active filter treatment while on, Starred shows the filled
// star before its label, and a press reaches the page; fails_when=a toggle has no aria-pressed, keeps the inactive look
// while on, shows an outline star or no star, or a press does nothing; why_new=move-unread-starred-to-filters 3.2
it('draws each toggle pressed and active while on, with the filled star on Starred', async () => {
  const onUnread = vi.fn(),
    onStarred = vi.fn();
  await renderAll({
    unread: { on: false, onToggle: onUnread },
    starred: { on: false, onToggle: onStarred },
  });
  for (const toggle of [unreadToggle()!, starredToggle()!]) {
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(toggle.classList.contains('brief-inbox__filter')).toBe(true);
    expect(toggle.classList.contains('brief-inbox__filter--active')).toBe(false);
  }
  expect(unreadToggle()!.textContent).toBe('Unread');
  expect(starredToggle()!.textContent).toBe('Starred');
  // The filled glyph (an inline SVG), before the label.
  const glyph = starredToggle()!.querySelector('svg.inbox-star__glyph');
  expect(glyph).not.toBeNull();
  expect(starredToggle()!.firstElementChild).toBe(glyph);
  await act(async () => unreadToggle()!.click());
  await act(async () => starredToggle()!.click());
  expect([onUnread.mock.calls.length, onStarred.mock.calls.length]).toEqual([1, 1]);
  await renderAll({ unread: { on: true }, starred: { on: true } });
  for (const toggle of [unreadToggle()!, starredToggle()!]) {
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    expect(toggle.classList.contains('brief-inbox__filter--active')).toBe(true);
  }
});

// Value: protects=the toggles show no count (inbox-filters "Counts"): the visible label and the accessible name are
// the filter's name only; fails_when=a number returns to a toggle or to its name;
// why_new=refine-dock-citations-and-inbox-controls 2.1
it('shows no count in a toggle or in its name', async () => {
  await renderAll({ unread: { on: false }, starred: { on: true } });
  for (const toggle of [unreadToggle()!, starredToggle()!]) {
    expect(toggle.querySelector('.brief-inbox__filter-count')).toBeNull();
    expect(toggle.textContent).not.toMatch(/\d/);
  }
  expect(unreadToggle()!.getAttribute('aria-label')).toBe('Unread');
  expect(starredToggle()!.getAttribute('aria-label')).toBe('Starred');
});

// Value: protects=while Starred is on, People and Attachments stay in the row as unavailable buttons with the reason
// "Not available with Starred", and neither opens nor toggles (inbox-filters "Starred makes People unavailable");
// fails_when=they are hidden, look available, have no reachable reason, or a press opens People or toggles Attachments;
// why_new=move-unread-starred-to-filters 3.2
it('shows People and Attachments unavailable with Starred, with the reason', async () => {
  const onAttachments = vi.fn();
  await renderAll({ unread: { on: false }, starred: { on: true }, onAttachments });
  for (const control of [people()!, attachments()!]) {
    expect(control.getAttribute('aria-disabled')).toBe('true');
    expect(control.getAttribute('aria-description')).toBe('Not available with Starred');
    // The reason shows under the pointer too, as the other unavailable controls show theirs.
    expect(control.getAttribute('title')).toBe('Not available with Starred');
    expect(control.classList.contains('brief-ui-button--unavailable')).toBe(true);
    expect(control.classList.contains('brief-inbox__filter--active')).toBe(false);
    expect(control.disabled).toBe(false);
  }
  expect(attachments()!.getAttribute('aria-pressed')).toBe('false');
  await act(async () => attachments()!.click());
  expect(onAttachments).not.toHaveBeenCalled();
  await act(async () => people()!.click());
  expect(document.body.querySelector('input[aria-label="Search people"]')).toBeNull();
  // Starred off: both work again.
  await renderAll({ unread: { on: false }, starred: { on: false }, onAttachments });
  for (const control of [people()!, attachments()!]) {
    expect(control.getAttribute('aria-disabled')).toBeNull();
    expect(control.getAttribute('aria-description')).toBeNull();
  }
  await act(async () => attachments()!.click());
  expect(onAttachments).toHaveBeenCalledTimes(1);
});
