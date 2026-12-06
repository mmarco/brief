// @vitest-environment jsdom
/**
 * The People popup (compact-inbox-density-and-controls D5, D6; inbox-filters "The People filter narrows the list to one
 * Contact or to Favorites"; inbox-attention "The People filter popup opens Attention settings").
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setBriefForTests } from '../../lib/brief.js';
import { NavigationHistoryProvider, useNavigationHistory } from '../../lib/navigationHistoryContext';
import { InboxPeopleFilter, type InboxPeopleChoice } from './InboxPeopleFilter';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
let listContactsPage: ReturnType<typeof vi.fn>;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  listContactsPage = vi.fn(async (request: { query?: string }) => ({
    items: request.query ? [] : [anna, luis],
    nextCursor: null,
  }));
  setBriefForTests({ listContactsPage });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setBriefForTests(null);
});

const anna = { id: 'c-anna', displayName: 'Anna Lindqvist', avatarUri: null, lastInteractionAt: null, contentCount: 3 };
const luis = { id: 'c-luis', displayName: 'Luis Ortega', avatarUri: null, lastInteractionAt: null, contentCount: 1 };

function Where(): JSX.Element {
  return React.createElement('span', { 'data-testid': 'where' }, useLocation().pathname);
}
async function render(choice: Partial<InboxPeopleChoice> = {}): Promise<ReturnType<typeof vi.fn>> {
  const onChoose = vi.fn();
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox'] },
        React.createElement(InboxPeopleFilter, {
          favorites: false,
          name: null,
          favoritesCount: null,
          onChoose,
          ...choice,
        }),
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '*', element: React.createElement(Where) }),
        ),
      ),
    ),
  );
  return onChoose;
}
const trigger = () => host.querySelector<HTMLButtonElement>('[data-testid="inbox-people"]')!;
const popup = () => document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="People"]')!;
const scroll = () => popup().querySelector<HTMLElement>('[data-testid="inbox-people-scroll"]')!;
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 260)));
async function open(): Promise<void> {
  await act(async () => trigger().click());
  await settle();
}
const option = (name: string) =>
  [...popup().querySelectorAll<HTMLButtonElement>('[data-testid="inbox-people-option"]')].find((b) =>
    b.textContent?.startsWith(name),
  );
const optionNames = () =>
  [...scroll().querySelectorAll<HTMLButtonElement>('[data-testid="inbox-people-option"]')].map(
    (b) => b.querySelector('.inbox-people__name')?.textContent,
  );
async function type(text: string): Promise<void> {
  const search = popup().querySelector<HTMLInputElement>('input[aria-label="Search people"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, text);
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

// Value: protects=the popup's order (D6): the pinned Attention settings link outside the scroll region, then Everyone
// (checked with no choice), Favorites with its count, a rule, then the first Contacts read with an empty query;
// fails_when=the settings link scrolls with the choices, Everyone or Favorites is missing or out of order, or the
// Contacts wait for typed text; why_new=compact-inbox-density-and-controls 3.4
it('pins Attention settings above Everyone, Favorites, a rule and the first Contacts', async () => {
  await render({ favoritesCount: 4 });
  await open();
  const controls = [...popup().querySelectorAll<HTMLElement>('a, button, input')];
  const settings = controls[0]!;
  expect(settings.tagName).toBe('A');
  expect(settings.textContent).toBe('tuneAttention settings…');
  expect(settings.getAttribute('href')).toBe('/contacts?view=attention');
  expect(scroll().contains(settings)).toBe(false);
  expect(popup().querySelector('.inbox-people__head + [role="separator"]')).not.toBeNull();
  expect(optionNames()).toEqual(['Everyone', 'Favorites', 'Anna Lindqvist', 'Luis Ortega']);
  expect(option('Everyone')!.getAttribute('aria-pressed')).toBe('true');
  expect(option('Favorites')!.getAttribute('aria-pressed')).toBe('false');
  expect(option('Favorites')!.querySelector('.inbox-people__count')?.textContent).toBe('4');
  // A rule between Favorites and the Contacts.
  expect(option('Favorites')!.nextElementSibling?.getAttribute('role')).toBe('separator');
  expect(listContactsPage).toHaveBeenCalledWith(expect.objectContaining({ query: '', filter: 'all', limit: 10 }));
  // The search field stays at the top of the scroll region.
  expect(scroll().firstElementChild?.querySelector('input[aria-label="Search people"]')).not.toBeNull();
});

// Value: protects=a pending or failed Favorites count shows no number (spec); fails_when=the popup shows 0 or "null";
// why_new=compact-inbox-density-and-controls 3.4
it('shows no Favorites number while the count is unknown', async () => {
  await render({ favoritesCount: null });
  await open();
  expect(option('Favorites')!.querySelector('.inbox-people__count')).toBeNull();
  expect(option('Favorites')!.textContent).toBe('Favorites');
});

// Value: protects=each choice reaches the page as one People pick and closes the popup; fails_when=Favorites or
// Everyone sends nothing or a Contact id, or a Contact loses its name; why_new=compact-inbox-density-and-controls 3.4
it('sends Favorites, Everyone or a Contact as the People pick', async () => {
  const onChoose = await render();
  await open();
  await act(async () => option('Favorites')!.click());
  expect(onChoose).toHaveBeenLastCalledWith({ kind: 'favorites' });
  await open();
  await act(async () => option('Everyone')!.click());
  expect(onChoose).toHaveBeenLastCalledWith({ kind: 'everyone' });
  await open();
  await act(async () => option('Anna Lindqvist')!.click());
  expect(onChoose).toHaveBeenLastCalledWith({ kind: 'contact', id: 'c-anna', name: 'Anna Lindqvist' });
  expect(onChoose).toHaveBeenCalledTimes(3);
});

// Value: protects=Attention settings… opens the Attention rules screen and changes no People choice (inbox-attention
// "Open settings from the People popup"); fails_when=the link chooses or clears People, or goes elsewhere;
// why_new=compact-inbox-density-and-controls 3.4
it('opens the Attention rules screen from the settings link without a People choice', async () => {
  const onChoose = await render({ favorites: true, name: null });
  await open();
  await act(async () => popup().querySelector<HTMLAnchorElement>('a[href="/contacts?view=attention"]')!.click());
  expect(host.querySelector('[data-testid="where"]')?.textContent).toBe('/contacts');
  expect(onChoose).not.toHaveBeenCalled();
});

// Value: protects=Back from Attention rules returns to the Inbox it opened from (inbox-attention "Open settings from the
// People popup": Back returns to the same Inbox view, page and selected item); fails_when=the link bypasses the
// navigation trail, so Back has no Inbox entry; why_new=compact-inbox-density-and-controls 7.2 (Electron flow found it)
it('opens Attention rules as a drill-down, so Back returns to the Inbox', async () => {
  let controller: ReturnType<typeof useNavigationHistory> | undefined;
  function Probe(): JSX.Element {
    controller = useNavigationHistory();
    return React.createElement(Where);
  }
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/inbox?mode=standard'] },
        React.createElement(
          NavigationHistoryProvider,
          null,
          React.createElement(InboxPeopleFilter, {
            favorites: false,
            name: null,
            favoritesCount: null,
            onChoose: vi.fn(),
          }),
          React.createElement(Probe),
        ),
      ),
    ),
  );
  await open();
  await act(async () => popup().querySelector<HTMLAnchorElement>('a[href="/contacts?view=attention"]')!.click());
  expect(host.querySelector('[data-testid="where"]')?.textContent).toBe('/contacts');
  expect(controller?.back?.href).toBe('/inbox?mode=standard');
});

// Value: protects=the three Contacts states keep distinct texts, and with Contacts unavailable Everyone, Favorites and
// the settings link stay usable (spec "Contacts unavailable"); fails_when=a state reuses another's text, or a failed
// read disables the fixed choices; why_new=compact-inbox-density-and-controls 3.4
it('keeps the Searching, no-matches and unavailable states, with the fixed choices usable', async () => {
  let release: (() => void) | undefined;
  listContactsPage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ items: [], nextCursor: null });
      }),
  );
  await render();
  await act(async () => trigger().click());
  expect(popup().textContent).toContain('Searching Contacts…');
  await act(async () => release!());
  await type('zz');
  await settle();
  expect(popup().textContent).toContain('No Contacts match.');
  listContactsPage.mockRejectedValueOnce(new Error('reader-unavailable'));
  await type('zzz');
  await settle();
  expect(popup().querySelector('[role="alert"]')?.textContent).toBe('Contacts are unavailable.');
  expect(option('Everyone')!.disabled).toBe(false);
  expect(option('Favorites')!.disabled).toBe(false);
  expect(popup().querySelector('a[href="/contacts?view=attention"]')).not.toBeNull();
});

// Value: protects=the trigger names Favorites with the active treatment and the accessible name "People: Favorites",
// and a Contact by name; fails_when=Favorites reads as "People" or inactive; why_new=compact-inbox-density-and-controls 3.4
it('names Favorites or the Contact on the trigger with the active treatment', async () => {
  await render();
  expect(trigger().getAttribute('aria-label')).toBe('People');
  expect(trigger().classList.contains('brief-inbox__filter--active')).toBe(false);
  await render({ favorites: true });
  expect(trigger().querySelector('.brief-inbox__source-text')?.textContent).toBe('Favorites');
  expect(trigger().getAttribute('aria-label')).toBe('People: Favorites');
  expect(trigger().classList.contains('brief-inbox__filter--active')).toBe(true);
  await render({ contactId: 'c-anna', name: 'Anna Lindqvist' });
  expect(trigger().getAttribute('aria-label')).toBe('People: Anna Lindqvist');
  expect(trigger().classList.contains('brief-inbox__filter--active')).toBe(true);
});
