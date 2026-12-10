// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { GoogleSourceCardsPage } from './GoogleSourceCardsPage';
import type { GoogleCardAccount, GoogleSourceCardDetail } from '../../../shared/web/googleSourceCards.js';
import { setBriefForTests } from '../lib/brief.js';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.useRealTimers();
});

it('shows account-attributed retained-card and removal coverage with current Search and Contact guidance', async () => {
  const list = vi.fn(async () => ({ items: [], nextCursor: null }));
  setBriefForTests({
    googleCardAccounts: async () => [
      {
        accountId: 'a',
        accountLabel: 'a@example.com',
        count: 12,
        enabled: false,
        importStatus: 'completed',
        lastSuccessAt: 1,
        removalCoverage: 'unverified',
        lastError: null,
      },
    ],
    listGoogleSourceCards: list,
    getGoogleSourceCard: async () => null,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(MemoryRouter, null, React.createElement(GoogleSourceCardsPage)));
  });
  await act(async () => {});
  expect(container.textContent).toContain('a@example.com · 12 stored cards · Disconnected, kept locally');
  expect(container.textContent).toContain('Removal coverage is unverified');
  expect(container.textContent).toContain('appear in Search and link to Contact interactions');
  expect(list).toHaveBeenCalledWith('a', null, 50);
});

// Review S12: the last import error reads in the catalog's plain words, never as its code.
it('says the last import error in plain words, with no code', async () => {
  setBriefForTests({
    googleCardAccounts: async () => [
      {
        accountId: 'a',
        accountLabel: 'a@example.com',
        count: 1,
        enabled: true,
        importStatus: 'abandoned',
        lastSuccessAt: null,
        removalCoverage: 'verified',
        lastError: 'google-contacts-unavailable',
      },
    ],
    listGoogleSourceCards: vi.fn(async () => ({ items: [], nextCursor: null })),
    getGoogleSourceCard: async () => null,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(MemoryRouter, null, React.createElement(GoogleSourceCardsPage)));
  });
  await act(async () => {});
  expect(container.textContent).toContain('Importing Google Contacts stopped: Brief could not reach this source.');
  expect(container.textContent).not.toContain('google-contacts-unavailable');
});

it('keeps Google custom values, multiple labeled emails and provenance without inventing a Contact', async () => {
  vi.useFakeTimers();
  const association = vi.fn(async () => null);
  const quietAssociation = vi.fn(async () => null);
  const card: GoogleSourceCardDetail = {
    id: 'google-1',
    accountId: 'a',
    displayName: 'Anna Lindqvist',
    nativeKey: 'people/1',
    modifiedAt: 1000,
    card: {
      source: 'google-contacts',
      identifiers: [],
      metadata: { source: 'CONTACT' },
      fields: {
        emailAddresses: [
          { value: 'anna@work.example', type: 'work' },
          { value: 'anna@example.com', type: 'home' },
        ],
        userDefined: [{ key: 'Desk', value: 'North wing' }],
        organizations: [{ name: 'Designrocket', title: 'Director' }],
        urls: [{ value: 'https://example.com/anna' }],
      },
    },
  };
  setBriefForTests({
    googleCardAccounts: async () => [
      {
        accountId: 'a',
        accountLabel: 'anna@example.com',
        count: 1,
        enabled: true,
        importStatus: 'completed',
        lastSuccessAt: 1,
        removalCoverage: 'verified',
        lastError: null,
      },
    ],
    listGoogleSourceCards: async () => ({ items: [], nextCursor: null }),
    getGoogleSourceCard: async () => card,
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
        { initialEntries: ['/content?tab=google-cards&account=a&record=google-1'] },
        React.createElement(GoogleSourceCardsPage),
      ),
    ),
  );
  const detail = container.querySelector('[aria-label="Google card detail"]')!;
  expect(association).toHaveBeenCalledWith('google-1');
  expect(quietAssociation).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1_000));
  expect(quietAssociation).toHaveBeenCalledWith('google-1');
  for (const value of [
    'anna@work.example',
    'anna@example.com',
    'Desk',
    'North wing',
    'Designrocket',
    'Director',
    'https://example.com/anna',
  ]) {
    expect(detail.textContent).toContain(value);
  }
  expect(detail.querySelector('a')).toBeNull();
  expect(detail.querySelector('details')?.open).toBe(false);
  expect(detail.querySelector('details')?.textContent).toContain('people/1');
});

it('never exposes the old account association after switching cards', async () => {
  let resolveOld!: (id: string | null) => void;
  const oldAssociation = new Promise<string | null>((resolve) => {
    resolveOld = resolve;
  });
  const card = (accountId: string, id: string): GoogleSourceCardDetail => ({
    id,
    accountId,
    displayName: `${accountId} person`,
    nativeKey: id,
    modifiedAt: null,
    card: { source: 'google-contacts', identifiers: [], fields: {}, metadata: {} },
  });
  const account = (accountId: string): GoogleCardAccount => ({
    accountId,
    accountLabel: `${accountId}@example.com`,
    count: 1,
    enabled: true,
    importStatus: 'completed',
    lastSuccessAt: 1,
    removalCoverage: 'verified',
    lastError: null,
  });
  setBriefForTests({
    googleCardAccounts: async () => [account('a'), account('b')],
    listGoogleSourceCards: async () => ({ items: [], nextCursor: null }),
    getGoogleSourceCard: async (accountId: string, id: string) => card(accountId, id),
    getContactForSourceCard: (id: string) => (id === 'old' ? oldAssociation : Promise.resolve(null)),
  });
  function Harness(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(GoogleSourceCardsPage),
      React.createElement(
        'button',
        { id: 'switch-account', onClick: () => navigate('/content?tab=google-cards&account=b&record=new') },
        'Switch',
      ),
    );
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=google-cards&account=a&record=old'] },
        React.createElement(Harness),
      ),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>('#switch-account')!.click());
  await act(async () => resolveOld('contact-from-a'));
  expect(container.querySelector('[aria-label="Google card detail"]')?.textContent).toContain('b person');
  expect(container.querySelector('a[href="/contact/contact-from-a"]')).toBeNull();
});

it('drops a pending account response when its Content tab unmounts', async () => {
  let resolveAccounts!: (accounts: GoogleCardAccount[]) => void;
  const accounts = new Promise<GoogleCardAccount[]>((resolve) => {
    resolveAccounts = resolve;
  });
  const list = vi.fn();
  setBriefForTests({ googleCardAccounts: () => accounts, listGoogleSourceCards: list });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(React.createElement(MemoryRouter, null, React.createElement(GoogleSourceCardsPage)));
  });
  await act(async () => {
    root!.unmount();
  });
  root = undefined;
  await act(async () => {
    resolveAccounts([
      {
        accountId: 'a',
        accountLabel: 'a@example.com',
        count: 1,
        enabled: true,
        importStatus: 'completed',
        lastSuccessAt: 1,
        removalCoverage: 'verified',
        lastError: null,
      },
    ]);
  });
  expect(list).not.toHaveBeenCalled();
});

it('revalidates selected detail on Refresh and clears its error when another card opens', async () => {
  const account: GoogleCardAccount = {
    accountId: 'a',
    accountLabel: 'a@example.com',
    count: 2,
    enabled: true,
    importStatus: 'completed',
    lastSuccessAt: 1,
    removalCoverage: 'verified',
    lastError: null,
  };
  const card = (id: string): GoogleSourceCardDetail => ({
    id,
    accountId: 'a',
    displayName: `${id} card`,
    nativeKey: id,
    modifiedAt: null,
    card: { source: 'google-contacts', identifiers: [], fields: {}, metadata: {} },
  });
  let firstAvailable = true;
  setBriefForTests({
    googleCardAccounts: async () => [account],
    listGoogleSourceCards: async () => ({ items: [], nextCursor: null }),
    getGoogleSourceCard: async (_accountId: string, id: string) =>
      id === 'first' ? (firstAvailable ? card(id) : null) : card(id),
    getContactForSourceCard: async () => null,
  });
  function Harness(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(GoogleSourceCardsPage),
      React.createElement(
        'button',
        { id: 'choose-second', onClick: () => navigate('/content?tab=google-cards&account=a&record=second') },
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
        { initialEntries: ['/content?tab=google-cards&account=a&record=first'] },
        React.createElement(Harness),
      ),
    );
  });
  expect(container.querySelector('[aria-label="Google card detail"]')?.textContent).toContain('first card');

  firstAvailable = false;
  await act(async () => {
    (container.querySelector('.page__header button') as HTMLButtonElement).click();
  });
  expect(container.querySelector('[aria-label="Google card detail"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Card unavailable');

  await act(async () => {
    (container.querySelector('#choose-second') as HTMLButtonElement).click();
  });
  expect(container.querySelector('[aria-label="Google card detail"]')?.textContent).toContain('second card');
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it('pages cards 50 at a time with the account count, and a new account starts on page 1', async () => {
  const account = (accountId: string, count: number): GoogleCardAccount => ({
    accountId,
    accountLabel: `${accountId}@example.com`,
    count,
    enabled: true,
    importStatus: 'completed',
    lastSuccessAt: 1,
    removalCoverage: 'verified',
    lastError: null,
  });
  const list = vi.fn(async (accountId: string, cursor: string | null, limit: number) => {
    const total = accountId === 'a' ? 60 : 3,
      start = cursor ? Number(cursor) : 0,
      end = Math.min(total, start + limit);
    return {
      items: Array.from({ length: end - start }, (_v, i) => ({
        id: `${accountId}${start + i}`,
        displayName: `Card ${accountId}${start + i}`,
      })),
      nextCursor: end < total ? String(end) : null,
    };
  });
  setBriefForTests({
    googleCardAccounts: async () => [account('a', 60), account('b', 3)],
    listGoogleSourceCards: list,
    getGoogleSourceCard: async () => null,
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/content?tab=google-cards&account=a'] },
        React.createElement(GoogleSourceCardsPage),
      ),
    );
  });
  await act(async () => {});
  const label = () => container.querySelector('[data-testid="page-label"]')?.textContent;
  const rows = () => container.querySelectorAll('[data-testid="google-cards-list"] > li');
  expect([rows().length, label()]).toEqual([50, 'Page 1 of 2 · 1–50 of 60 cards']);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.click());
  expect([rows().length, label()]).toEqual([10, 'Page 2 of 2 · 51–60 of 60 cards']);
  expect(list).toHaveBeenLastCalledWith('a', '50', 50);
  await act(async () => {
    const select = container.querySelector('select')!;
    select.value = 'b';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => {});
  expect([rows().length, label()]).toEqual([3, 'Page 1 of 1 · 1–3 of 3 cards']);
  expect(list).toHaveBeenLastCalledWith('b', null, 50);
});
it('retains first account and detail flights, then keeps the held card on quiet failure', async () => {
  const account: GoogleCardAccount = {
    accountId: 'a',
    accountLabel: 'a@example.com',
    count: 1,
    enabled: true,
    importStatus: 'completed',
    lastSuccessAt: 1,
    removalCoverage: 'verified',
    lastError: null,
  };
  const card: GoogleSourceCardDetail = {
    id: 'c',
    accountId: 'a',
    displayName: 'Held Google card',
    nativeKey: 'c',
    modifiedAt: null,
    card: { source: 'google-contacts', identifiers: [], fields: {}, metadata: {} },
  };
  let changed: ((change: { accountId: string; sequence: number; removal?: boolean }) => void) | undefined;
  let releaseAccounts: (value: GoogleCardAccount[]) => void = () => undefined;
  let releaseDetail: (value: GoogleSourceCardDetail) => void = () => undefined;
  let releaseQuiet: (value: GoogleSourceCardDetail) => void = () => undefined;
  let rejectQuiet: (error: Error) => void = () => undefined;
  const foregroundAccounts = vi.fn(
    () =>
      new Promise<GoogleCardAccount[]>((resolve) => {
        releaseAccounts = resolve;
      }),
  );
  const foregroundDetail = vi.fn(
    () =>
      new Promise<GoogleSourceCardDetail>((resolve) => {
        releaseDetail = resolve;
      }),
  );
  const backgroundAccounts = vi.fn(async () => [account]);
  const backgroundDetail = vi.fn(
    () =>
      new Promise<GoogleSourceCardDetail>((resolve, reject) => {
        releaseQuiet = resolve;
        rejectQuiet = reject;
      }),
  );
  setBriefForTests({
    googleCardAccounts: foregroundAccounts,
    listGoogleSourceCards: async () => ({ items: [], nextCursor: null }),
    getGoogleSourceCard: foregroundDetail,
    getContactForSourceCard: async () => 'contact',
    backgroundReads: {
      googleCardAccounts: backgroundAccounts,
      listGoogleSourceCards: async () => ({ items: [], nextCursor: null }),
      getGoogleSourceCard: backgroundDetail,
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
        { initialEntries: ['/content?tab=google-cards&account=a&record=c'] },
        React.createElement(GoogleSourceCardsPage),
      ),
    ),
  );
  await act(async () => changed?.({ accountId: 'a', sequence: 1 }));
  expect(foregroundAccounts).toHaveBeenCalledTimes(1);
  expect(backgroundAccounts).not.toHaveBeenCalled();
  expect(foregroundDetail).toHaveBeenCalledTimes(1);
  expect(backgroundDetail).not.toHaveBeenCalled();
  await act(async () => releaseAccounts([account]));
  await act(async () => releaseDetail(card));
  expect(backgroundAccounts).toHaveBeenCalledTimes(1);
  expect(backgroundDetail).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain('Held Google card');
  await act(async () => rejectQuiet(new Error('reader unavailable')));
  expect(container.textContent).toContain('Held Google card');
  expect(container.textContent).toContain('Card unavailable');
  await act(async () => changed?.({ accountId: 'a', sequence: 2 }));
  await act(async () => releaseQuiet({ ...card, displayName: 'Updated Google card' }));
  expect(container.textContent).toContain('Updated Google card');
  expect(container.textContent).not.toContain('Card unavailable');
  await act(async () => changed?.({ accountId: 'a', sequence: 3, removal: true }));
  expect(container.textContent).not.toContain('Updated Google card');
});

// Value: protects=a Google card is a Content reader with Delete from Brief through the shared owner, purged at once
// with focus on its heading even when the broadcast precedes the reply; fails_when=no control, the card lingers or
// focus is lost; seam=the real dialog with a bridge fake emitting the purge first.
it('deletes a Google card from Brief through the shared control and shows the purged view with focus', async () => {
  const { deleteBridge, confirmDeleteFromBrief } = await import('../components/testing/deleteFromBrief.js');
  let gone = false;
  const card: GoogleSourceCardDetail = {
    id: 'google-1',
    accountId: 'a',
    displayName: 'Anna Lindqvist',
    nativeKey: 'people/1',
    modifiedAt: 1000,
    card: {
      source: 'google-contacts',
      identifiers: [],
      metadata: {},
      fields: { userDefined: [{ key: 'Desk', value: 'North wing' }] },
    },
  };
  const bridge = deleteBridge('google-1', 'google-contacts');
  setBriefForTests({
    ...bridge,
    googleCardAccounts: async () => [
      {
        accountId: 'a',
        accountLabel: 'anna@example.com',
        count: 1,
        enabled: true,
        importStatus: 'completed',
        lastSuccessAt: 1,
        removalCoverage: 'verified',
        lastError: null,
      },
    ],
    listGoogleSourceCards: async () => ({ items: [], nextCursor: null }),
    getGoogleSourceCard: async () => (gone ? null : card),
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
        { initialEntries: ['/content?tab=google-cards&account=a&record=google-1'] },
        React.createElement(GoogleSourceCardsPage),
      ),
    );
  });
  await act(async () => {});
  await act(async () => {});
  expect(container.textContent).toContain('North wing');
  await confirmDeleteFromBrief(container);
  const heading = document.activeElement as HTMLElement;
  expect(heading.tagName).toBe('H2');
  expect(heading.textContent).toBe('Deleted from Brief');
  expect(container.textContent).not.toContain('North wing');
  expect(container.textContent).not.toContain('Card unavailable');
});
