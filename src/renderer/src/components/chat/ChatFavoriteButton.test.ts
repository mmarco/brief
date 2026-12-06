// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { ChatFavoriteButton } from './ChatFavoriteButton';
import { setBriefForTests } from '../../lib/brief.js';
let revision = 0;
vi.mock('../../lib/chatState', () => ({ useOptionalChatState: () => ({ revision }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const target = { kind: 'contact' as const, contactId: 'anna' };
const render = () => root.render(React.createElement(ChatFavoriteButton, { target }));
const button = () => host.querySelector('button')!;
beforeEach(() => {
  revision = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});
it('keeps the committed favorite usable while refreshing and ignores the late refresh reply', async () => {
  let resolveRead: (value: boolean) => void = () => {};
  const read = vi
    .fn()
    .mockResolvedValueOnce(true)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((yes) => {
          resolveRead = yes;
        }),
    )
    .mockResolvedValue(false);
  const save = vi.fn(async () => {});
  setBriefForTests({ chatFavoriteState: read, setChatFavorite: save });
  await act(async () => render());
  expect(button().getAttribute('aria-label')).toBe('Remove favorite');
  revision++;
  act(() => render());
  expect(button().getAttribute('aria-label')).toBe('Remove favorite');
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  expect(save).toHaveBeenCalledWith(target, false);
  expect(button().getAttribute('aria-label')).toBe('Add favorite');
  // The refresh started before the write: its reply must not put the old state back.
  await act(async () => resolveRead(true));
  expect(button().getAttribute('aria-label')).toBe('Add favorite');
});
it('stays usable while Chat revisions keep restarting a slow background read', async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(false)
    .mockImplementation(() => new Promise<boolean>(() => {}));
  const save = vi.fn(async () => {});
  setBriefForTests({ chatFavoriteState: read, setChatFavorite: save });
  await act(async () => render());
  expect(button().getAttribute('aria-label')).toBe('Add favorite');
  // Source changes from a running backfill bump the revision before any re-read can finish.
  for (let i = 0; i < 5; i++) {
    revision++;
    act(() => render());
  }
  expect(read).toHaveBeenCalledTimes(6);
  expect(button().disabled).toBe(false);
  await act(async () => button().click());
  expect(save).toHaveBeenCalledWith(target, true);
  expect(button().getAttribute('aria-label')).toBe('Remove favorite');
});
it('does not carry a previous Contact state or late reply into another target', async () => {
  let resolveOld: (value: boolean) => void = () => {};
  const read = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((yes) => {
          resolveOld = yes;
        }),
    )
    .mockResolvedValue(false);
  const save = vi.fn(async () => {});
  setBriefForTests({ chatFavoriteState: read, setChatFavorite: save });
  act(() => render());
  expect(button().disabled).toBe(true);
  await act(async () =>
    root.render(React.createElement(ChatFavoriteButton, { target: { kind: 'contact', contactId: 'dev' } })),
  );
  await act(async () => resolveOld(true));
  expect(button().getAttribute('aria-label')).toBe('Add favorite');
  await act(async () => button().click());
  expect(save).toHaveBeenCalledWith({ kind: 'contact', contactId: 'dev' }, true);
});

// The compact star beside the Search page's field (polish-manuscript-red-screens).
it('a star adds the query to Favorites and removes it again, naming what it does', async () => {
  let saved = false;
  const set = vi.fn(async (_target: unknown, value: boolean) => {
    saved = value;
  });
  setBriefForTests({ chatFavoriteState: async () => saved, setChatFavorite: set });
  await act(async () =>
    root.render(
      React.createElement(ChatFavoriteButton, { compact: true, target: { kind: 'search', query: 'launch' } }),
    ),
  );
  const star = host.querySelector<HTMLButtonElement>('[data-testid="favorite-toggle"]')!;
  expect(star.getAttribute('aria-label')).toBe('Add favorite');
  expect(star.getAttribute('aria-pressed')).toBe('false');
  expect(star.textContent).toBe('star');
  expect(star.classList.contains('brief-star-button')).toBe(true);
  expect(star.classList.contains('brief-star-button--set')).toBe(false);
  await act(async () => star.click());
  expect(set).toHaveBeenLastCalledWith({ kind: 'search', query: 'launch' }, true);
  expect(star.getAttribute('aria-label')).toBe('Remove favorite');
  expect(star.getAttribute('aria-pressed')).toBe('true');
  // The shared star states (unify-inbox-stars D7): a filled glyph and the set class while it is a favorite.
  expect([...star.classList]).toEqual(expect.arrayContaining(['brief-star-button', 'brief-star-button--set']));
  expect(star.querySelector('svg.inbox-star__glyph')).not.toBeNull();
  await act(async () => star.click());
  expect(set).toHaveBeenLastCalledWith({ kind: 'search', query: 'launch' }, false);
  expect(star.getAttribute('aria-label')).toBe('Add favorite');
});

// Value: protects=the compact favorite keeps its state color while it loads and while a change saves (the shared star
// states paint only an unavailable control in Input), says it is busy, and ignores a second click; fails_when=the star
// is disabled while busy and flashes the Input color; why_new=group 4 fix round 1 (review minor 4); seam=none
it('the compact star stays enabled and busy while it loads and saves', async () => {
  let answer!: (value: boolean) => void;
  let saved!: () => void;
  const set = vi.fn(() => new Promise<void>((resolve) => (saved = resolve)));
  setBriefForTests({
    chatFavoriteState: () => new Promise<boolean>((resolve) => (answer = resolve)),
    setChatFavorite: set,
  });
  await act(async () =>
    root.render(
      React.createElement(ChatFavoriteButton, { compact: true, target: { kind: 'search', query: 'launch' } }),
    ),
  );
  const star = host.querySelector<HTMLButtonElement>('[data-testid="favorite-toggle"]')!;
  expect([star.disabled, star.getAttribute('aria-busy')]).toEqual([false, 'true']);
  await act(async () => star.click());
  expect(set).not.toHaveBeenCalled();
  await act(async () => answer(true));
  expect([star.disabled, star.getAttribute('aria-busy'), star.getAttribute('aria-pressed')]).toEqual([
    false,
    null,
    'true',
  ]);
  await act(async () => star.click());
  expect(set).toHaveBeenCalledTimes(1);
  // Saving: still the set star, busy, and a second click sends nothing.
  expect([star.disabled, star.getAttribute('aria-busy')]).toEqual([false, 'true']);
  expect(star.classList.contains('brief-star-button--set')).toBe(true);
  await act(async () => star.click());
  expect(set).toHaveBeenCalledTimes(1);
  await act(async () => saved());
  expect([star.getAttribute('aria-busy'), star.getAttribute('aria-pressed')]).toEqual([null, 'false']);
});
