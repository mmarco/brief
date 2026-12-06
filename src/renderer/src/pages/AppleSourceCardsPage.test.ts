// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import type { AppleSourceCardDetail } from '../../../shared/web/appleSourceCards.js';
import { AppleSourceCardsPage } from './AppleSourceCardsPage.js';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
});

it('drops a pending selected card after leaving the Content tab', async () => {
  let resolveCard!: (card: AppleSourceCardDetail) => void;
  const detail = new Promise<AppleSourceCardDetail>((resolve) => {
    resolveCard = resolve;
  });
  const contactLookup = vi.fn();
  setBriefForTests({
    listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
    getAppleSourceCard: () => detail,
    getContactForSourceCard: contactLookup,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards&record=card'] },
        React.createElement(AppleSourceCardsPage),
      ),
    );
  });
  await act(async () => {
    root!.unmount();
  });
  root = undefined;
  await act(async () => {
    resolveCard({
      id: 'card',
      accountId: 'account',
      displayName: 'Person',
      nativeKey: 'native',
      card: {
        source: 'apple-contacts',
        identifiers: [],
        fields: {
          organization: '',
          jobTitle: '',
          birthday: null,
          postalAddresses: [],
          urls: [],
        },
      },
    });
  });
  expect(contactLookup).not.toHaveBeenCalled();
});

it('keeps imported Apple identifiers, organization, date, addresses and URLs inspectable', async () => {
  vi.useFakeTimers();
  const association = vi.fn(async () => null);
  const quietAssociation = vi.fn(async () => null);
  const card: AppleSourceCardDetail = {
    id: 'apple-1',
    accountId: 'account',
    displayName: 'Mina Park',
    nativeKey: 'native-1',
    card: {
      source: 'apple-contacts',
      identifiers: [
        { kind: 'email', label: 'Work', value: 'mina@work.example', normalizedValue: 'mina@work.example' },
        { kind: 'email', label: 'Home', value: 'mina@example.com', normalizedValue: 'mina@example.com' },
        { kind: 'phone', label: 'Mobile', value: '+1 202 555 0146', normalizedValue: '+12025550146' },
      ],
      fields: {
        organization: 'Designrocket',
        jobTitle: 'Director',
        birthday: '1987-05-19',
        postalAddresses: ['240 Market Street'],
        urls: ['https://example.com/mina'],
      },
    },
  };
  setBriefForTests({
    listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
    getAppleSourceCard: async () => card,
    getContactForSourceCard: association,
    backgroundReads: { getContactForSourceCard: quietAssociation },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards&record=apple-1'] },
        React.createElement(AppleSourceCardsPage),
      ),
    ),
  );
  const detail = container.querySelector('[aria-label="Apple card detail"]')!;
  expect(association).toHaveBeenCalledWith('apple-1');
  expect(quietAssociation).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(quietAssociation).toHaveBeenCalledWith('apple-1');
  for (const value of [
    'Mina Park',
    'mina@work.example',
    'mina@example.com',
    '+1 202 555 0146',
    'Designrocket',
    'Director',
    '1987-05-19',
    '240 Market Street',
    'https://example.com/mina',
  ]) {
    expect(detail.textContent).toContain(value);
  }
  expect(detail.querySelector('a')).toBeNull();
  expect(detail.querySelector('details')?.open).toBe(false);
});

it('revalidates a selected card on Refresh and clears an unavailable detail on navigation', async () => {
  const card = (id: string): AppleSourceCardDetail => ({
    id,
    accountId: 'account',
    displayName: `${id} card`,
    nativeKey: id,
    card: {
      source: 'apple-contacts',
      identifiers: [],
      fields: {
        organization: '',
        jobTitle: '',
        birthday: null,
        postalAddresses: [],
        urls: [],
      },
    },
  });
  let firstAvailable = true;
  setBriefForTests({
    listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
    getAppleSourceCard: async (id: string) => (id === 'first' ? (firstAvailable ? card(id) : null) : card(id)),
    getContactForSourceCard: async () => null,
  });
  function Harness(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(AppleSourceCardsPage),
      React.createElement(
        'button',
        { id: 'choose-second', onClick: () => navigate('/content?tab=apple-cards&record=second') },
        'Choose second',
      ),
    );
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards&record=first'] },
        React.createElement(Harness),
      ),
    );
  });
  expect(container.querySelector('[aria-label="Apple card detail"]')?.textContent).toContain('first card');

  firstAvailable = false;
  await act(async () => {
    (container.querySelector('.page__header button') as HTMLButtonElement).click();
  });
  expect(container.querySelector('[aria-label="Apple card detail"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Card unavailable');

  await act(async () => {
    (container.querySelector('#choose-second') as HTMLButtonElement).click();
  });
  expect(container.querySelector('[aria-label="Apple card detail"]')?.textContent).toContain('second card');
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('pages cards 50 at a time and labels the page without a total, since Apple cards have no count', async () => {
  const list = vi.fn(async (cursor: string | null, limit: number) => {
    const start = cursor ? Number(cursor) : 0,
      end = Math.min(70, start + limit);
    return {
      items: Array.from({ length: end - start }, (_v, i) => ({
        id: `c${start + i}`,
        displayName: `Card ${start + i}`,
      })),
      nextCursor: end < 70 ? String(end) : null,
    };
  });
  setBriefForTests({
    listAppleSourceCards: list,
    getAppleSourceCard: async () => null,
    getContactForSourceCard: async () => null,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards'] },
        React.createElement(AppleSourceCardsPage),
      ),
    );
  });
  await act(async () => {});
  const label = () => container.querySelector('[data-testid="page-label"]')?.textContent;
  const rows = () => container.querySelectorAll('[data-testid="apple-cards-list"] > li');
  expect([rows().length, label()]).toEqual([50, 'Page 1 · 1–50 cards']);
  expect(list).toHaveBeenLastCalledWith(null, 50);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.click());
  expect([rows().length, label()]).toEqual([20, 'Page 2 · 51–70 cards']);
  expect(container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.disabled).toBe(true);
});

it('Back from a card returns focus to its row', async () => {
  const card = (id: string): AppleSourceCardDetail => ({
    id,
    accountId: 'account',
    displayName: `${id} card`,
    nativeKey: id,
    card: {
      source: 'apple-contacts',
      identifiers: [],
      fields: { organization: '', jobTitle: '', birthday: null, postalAddresses: [], urls: [] },
    },
  });
  setBriefForTests({
    listAppleSourceCards: async () => ({
      items: [
        { id: 'c1', displayName: 'One' },
        { id: 'c2', displayName: 'Two' },
      ],
      nextCursor: null,
    }),
    getAppleSourceCard: async (id: string) => card(id),
    getContactForSourceCard: async () => null,
  });
  function Back(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement('button', { 'data-testid': 'back', onClick: () => navigate(-1) }, 'Back');
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/content', search: '?tab=apple-cards', key: 'cards-focus' }] },
        React.createElement(AppleSourceCardsPage),
        React.createElement(Back),
      ),
    );
  });
  await act(async () => {});
  await act(async () => container.querySelector<HTMLElement>('[data-row-id="c2"] button')!.click());
  await act(async () => {});
  expect(container.textContent).toContain('c2 card');
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="back"]')!.click());
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(document.activeElement?.closest('[data-row-id]')?.getAttribute('data-row-id')).toBe('c2');
});
it('keeps the first detail flight and held card through quiet revalidation failure', async () => {
  const card: AppleSourceCardDetail = {
    id: 'card',
    accountId: 'account',
    displayName: 'Held Apple card',
    nativeKey: 'card',
    card: {
      source: 'apple-contacts',
      identifiers: [],
      fields: {
        organization: '',
        jobTitle: '',
        birthday: null,
        postalAddresses: [],
        urls: [],
      },
    },
  };
  let changed: ((change: { accountId: string; sequence: number; removal?: boolean }) => void) | undefined;
  let releaseFirst: (value: AppleSourceCardDetail) => void = () => undefined;
  let releaseQuiet: (value: AppleSourceCardDetail) => void = () => undefined;
  let rejectQuiet: (error: Error) => void = () => undefined;
  const foreground = vi.fn(
    () =>
      new Promise<AppleSourceCardDetail>((resolve) => {
        releaseFirst = resolve;
      }),
  );
  const background = vi.fn(
    () =>
      new Promise<AppleSourceCardDetail>((resolve, reject) => {
        releaseQuiet = resolve;
        rejectQuiet = reject;
      }),
  );
  setBriefForTests({
    listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
    getAppleSourceCard: foreground,
    getContactForSourceCard: async () => 'contact',
    backgroundReads: {
      listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
      getAppleSourceCard: background,
      getContactForSourceCard: async () => 'contact',
    },
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => {
        changed = undefined;
      };
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards&record=card'] },
        React.createElement(AppleSourceCardsPage),
      ),
    ),
  );
  await act(async () => changed?.({ accountId: 'account', sequence: 1 }));
  expect(foreground).toHaveBeenCalledTimes(1);
  expect(background).not.toHaveBeenCalled();
  await act(async () => releaseFirst(card));
  expect(background).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('Held Apple card');
  await act(async () => rejectQuiet(new Error('reader unavailable')));
  expect(container.textContent).toContain('Held Apple card');
  expect(container.textContent).toContain('Card unavailable');
  await act(async () => changed?.({ accountId: 'account', sequence: 2 }));
  await act(async () => releaseQuiet({ ...card, displayName: 'Updated Apple card' }));
  expect(container.textContent).toContain('Updated Apple card');
  expect(container.textContent).not.toContain('Card unavailable');
  await act(async () => changed?.({ accountId: 'account', sequence: 3, removal: true }));
  expect(container.textContent).not.toContain('Updated Apple card');
});

it('fences a first card snapshot when its account is removed before the reply', async () => {
  const card: AppleSourceCardDetail = {
    id: 'card',
    accountId: 'account',
    displayName: 'Stale private card',
    nativeKey: 'card',
    card: {
      source: 'apple-contacts',
      identifiers: [],
      fields: { organization: '', jobTitle: '', birthday: null, postalAddresses: [], urls: [] },
    },
  };
  let changed: ((change: { accountId: string; sequence: number; removal?: boolean }) => void) | undefined;
  let releaseFirst: (value: AppleSourceCardDetail) => void = () => undefined;
  let rejectFresh: (error: Error) => void = () => undefined;
  const foreground = vi.fn(() =>
    foreground.mock.calls.length === 1
      ? new Promise<AppleSourceCardDetail>((resolve) => {
          releaseFirst = resolve;
        })
      : new Promise<AppleSourceCardDetail>((_resolve, reject) => {
          rejectFresh = reject;
        }),
  );
  const background = vi.fn(async () => {
    throw new Error('background unavailable');
  });
  setBriefForTests({
    listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
    getAppleSourceCard: foreground,
    getContactForSourceCard: async () => 'contact',
    backgroundReads: {
      listAppleSourceCards: async () => ({ items: [], nextCursor: null }),
      getAppleSourceCard: background,
    },
    onSourceDataChanged: (callback: typeof changed) => {
      changed = callback;
      return () => {
        changed = undefined;
      };
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards&record=card'] },
        React.createElement(AppleSourceCardsPage),
      ),
    ),
  );
  await act(async () => changed?.({ accountId: 'account', sequence: 1, removal: true }));
  expect(foreground).toHaveBeenCalledTimes(2);
  await act(async () => releaseFirst(card));
  expect(container.textContent).not.toContain('Stale private card');
  expect(background).not.toHaveBeenCalled();
  await act(async () => rejectFresh(new Error('reader unavailable')));
  expect(container.textContent).not.toContain('Stale private card');
  expect(container.textContent).toContain('Card unavailable');
});

// Value: protects=an Apple card is a Content reader with Delete from Brief through the shared owner, and its purged
// view replaces it at once and takes focus even when the broadcast precedes the reply; fails_when=no control, the card
// lingers, "Card unavailable" shows, or focus is lost; seam=the real dialog with a bridge fake emitting the purge first.
it('deletes an Apple card from Brief through the shared control and shows the purged view with focus', async () => {
  const { deleteBridge, confirmDeleteFromBrief } = await import('../components/testing/deleteFromBrief.js');
  let gone = false;
  const card: AppleSourceCardDetail = {
    id: 'apple-1',
    accountId: 'account',
    displayName: 'Mina Park',
    nativeKey: 'native-1',
    card: {
      source: 'apple-contacts',
      identifiers: [],
      fields: { organization: 'Retained Org', jobTitle: '', birthday: null, postalAddresses: [], urls: [] },
    },
  };
  const bridge = deleteBridge('apple-1', 'apple-contacts');
  const preview = vi.fn(bridge.sourceRecordDeletePreview);
  setBriefForTests({
    ...bridge,
    sourceRecordDeletePreview: preview,
    listAppleSourceCards: async () => ({
      items: gone ? [] : [{ id: 'apple-1', accountId: 'account', displayName: 'Mina Park', nativeKey: 'native-1' }],
      nextCursor: null,
    }),
    getAppleSourceCard: async () => (gone ? null : card),
    getContactForSourceCard: async () => null,
    onSourceDataChanged: () => () => undefined,
    sourceRecordDelete: async (request: { recordId: string; token: string }) => {
      gone = true;
      return bridge.sourceRecordDelete(request);
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=apple-cards&record=apple-1'] },
        React.createElement(AppleSourceCardsPage),
      ),
    );
  });
  await act(async () => {});
  expect(container.textContent).toContain('Retained Org');
  await confirmDeleteFromBrief(container);
  expect(preview).toHaveBeenCalledWith({ recordId: 'apple-1' });
  const heading = document.activeElement as HTMLElement;
  expect(heading.tagName).toBe('H2');
  expect(heading.textContent).toBe('Deleted from Brief');
  expect(container.textContent).not.toContain('Retained Org');
  expect(container.textContent).not.toContain('Card unavailable');
  expect(container.querySelector('[data-testid="apple-cards-list"]')?.textContent).not.toContain('Mina Park');
});
