// @vitest-environment jsdom
/** The Contacts list filter (canonical-contact-dedup): people by default. */
import { afterEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import { ContactListPage, markContactDecisionPending } from './ContactListPage';
import type { ContactFilter, ContactSummary } from '../../../shared/web/types';
import { allDayKey } from '../../../shared/web/allDayDate';
import { formatListDate } from '../lib/listDate';
import { setBriefForTests } from '../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

const person: ContactSummary = {
  id: 'p',
  displayName: 'Ana Silva',
  avatarUri: null,
  lastInteractionAt: null,
  contentCount: 3,
  kind: 'person',
  nameKnown: true,
  identityCount: 2,
};
const service: ContactSummary = { ...person, id: 's', displayName: 'Shop Orders', kind: 'service' };

it('lists Known people by default, every sender for a search or the Unknown senders scope, and keeps an explicit status', async () => {
  const page = vi.fn(async () => ({
    items: [{ ...person, status: 'unknown' as const, nameKnown: false }],
    nextCursor: null,
    total: 1,
    counts: { all: 1, people: 1, services: 0 },
  }));
  const open = async (search: string): Promise<void> => {
    act(() => root?.unmount());
    container?.remove();
    setBriefForTests({ listContactsPage: page, onSourceDataChanged: () => () => {} });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        React.createElement(
          MemoryRouter,
          { initialEntries: [`/contacts?${search}`] },
          React.createElement(ContactListPage),
        ),
      );
    });
    await act(async () => {});
  };
  await open('view=all');
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'people', status: 'known' });
  await open('view=all&query=shop');
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'people', query: 'shop' });
  await open('view=all&group=unknown');
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'people', group: 'unknown' });
  expect(container.textContent).toContain('Unknown sender');
  await open('filter=services&status=known&group=team&query=shop');
  expect(page).toHaveBeenLastCalledWith({
    limit: 50,
    filter: 'services',
    status: 'known',
    group: 'team',
    query: 'shop',
  });
  await open('view=all&order=recent');
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'people', status: 'known', order: 'recent' });
});

it('asks for people first and switches to services on demand', async () => {
  const page = vi.fn(async (opts: { filter?: ContactFilter }) => ({
    items: opts.filter === 'services' ? [service] : opts.filter === 'all' ? [person, service] : [person],
    nextCursor: null,
    total: opts.filter === 'services' ? 1 : opts.filter === 'all' ? 2 : 1,
    counts: { all: 2, people: 1, services: 1 },
  }));
  setBriefForTests({ listContactsPage: page, onSourceDataChanged: () => () => {} });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'basic-filter' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => {});

  expect(page).toHaveBeenCalledWith({ limit: 50, filter: 'people', status: 'known' });
  // People or Services only: the All kind and the Known/Unknown filter are gone (restructure-people-three-tabs).
  const kinds = [...container.querySelectorAll('.contact-list__filter button')].map((b) => b.textContent);
  expect(kinds).toEqual(['People', 'Services']);
  expect(container.querySelector('[data-testid="people-count-heading"]')?.textContent).toBe('1 person');
  expect(container.querySelector('[data-testid="people-dek"]')?.textContent).toBe('1 person and 1 service');

  const services = [...container.querySelectorAll<HTMLButtonElement>('.contact-list__filter button')].find(
    (b) => b.textContent === 'Services',
  )!;
  await act(async () => {
    services.click();
  });
  await act(async () => {});
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'services', status: 'known' });
  expect(container.textContent).toContain('1 service');
  expect(container.textContent).toContain('Shop Orders');
  expect(container.textContent).not.toContain('Ana Silva');
});

it('ignores an older filter response after switching to services', async () => {
  let finishPeople!: (value: {
    items: ContactSummary[];
    nextCursor: null;
    total: number;
    counts: Record<ContactFilter, number>;
  }) => void;
  const counts = { all: 2, people: 1, services: 1 };
  const page = vi.fn((opts: { filter?: ContactFilter }) =>
    opts.filter === 'people'
      ? new Promise<ReturnType<typeof result>>((resolve) => {
          finishPeople = resolve;
        })
      : Promise.resolve(result([service], 1, counts)),
  );
  function result(items: ContactSummary[], total: number, pageCounts: Record<ContactFilter, number>) {
    return { items, nextCursor: null as null, total, counts: pageCounts };
  }
  setBriefForTests({ listContactsPage: page, onSourceDataChanged: () => () => {} });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'rapid-filter' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  const services = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.startsWith('Services'),
  )!;
  await act(async () => {
    services.click();
  });
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'services', status: 'known' });
  await act(async () => {
    finishPeople(result([person], 1, counts));
  });
  expect(container.textContent).toContain('1 service');
  expect(container.textContent).toContain('Shop Orders');
  expect(container.textContent).not.toContain('Ana Silva');
  expect(container.textContent).not.toContain('Could not load People');
});

it('shows empty and failed queries honestly, then retries without hydrating rows', async () => {
  const getContact = vi.fn();
  const page = vi
    .fn()
    .mockRejectedValueOnce(new Error('read failed'))
    .mockResolvedValueOnce({ items: [], nextCursor: null, total: 0, counts: { all: 0, people: 0, services: 0 } });
  setBriefForTests({ listContactsPage: page, getContact, onSourceDataChanged: () => () => {} });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'error-retry' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('read failed');
  expect(container.textContent).not.toContain('Loading Contacts…');
  const retry = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Retry')!;
  await act(async () => retry.click());
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain('No people are available');
  expect(getContact).not.toHaveBeenCalled();
});

it('rejects a late pre-refresh response after a Contact decision starts the list again', async () => {
  const listeners = new Set<(change: { accountId: string; sequence: number }) => void>();
  const changed = (change: { accountId: string; sequence: number }) => {
    for (const listener of listeners) listener(change);
  };
  let finishOld!: (value: {
    items: ContactSummary[];
    nextCursor: null;
    total: number;
    counts: Record<ContactFilter, number>;
  }) => void;
  const counts = { all: 2, people: 2, services: 0 };
  const page = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockResolvedValueOnce({
      items: [{ ...person, id: 'new', displayName: 'Fresh Person' }],
      nextCursor: null,
      total: 1,
      counts,
    });
  setBriefForTests({
    listContactsPage: page,
    // Like the bridge: every subscriber hears each change.
    onSourceDataChanged: (callback: typeof changed) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'source-refresh' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => changed({ accountId: 'contacts', sequence: 1 }));
  expect(container.textContent).toContain('Fresh Person');
  await act(async () => finishOld({ items: [person], nextCursor: null, total: 1, counts }));
  expect(container.textContent).toContain('Fresh Person');
  expect(container.textContent).not.toContain('Ana Silva');
});

it('reloads a cached list after a source change while People routes are unmounted', async () => {
  const counts = { all: 1, people: 1, services: 0 };
  const page = vi
    .fn()
    .mockResolvedValueOnce({ items: [person], nextCursor: null, total: 1, counts })
    .mockResolvedValueOnce({ items: [{ ...person, displayName: 'Fresh Ana' }], nextCursor: null, total: 1, counts });
  const listeners = new Set<() => void>();
  setBriefForTests({
    listContactsPage: page,
    onSourceDataChanged: (callback: () => void) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  });
  function Detail(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement('button', { onClick: () => navigate('/settings') }, 'Elsewhere');
  }
  function Elsewhere(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement('button', { onClick: () => navigate(-2) }, 'Back to People');
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contacts?view=all'] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/contacts', element: React.createElement(ContactListPage) }),
          React.createElement(Route, { path: '/contact/:id', element: React.createElement(Detail) }),
          React.createElement(Route, { path: '/settings', element: React.createElement(Elsewhere) }),
        ),
      ),
    );
  });
  await act(async () => container.querySelector<HTMLAnchorElement>('.contact-list__link')!.click());
  await act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Elsewhere')!.click(),
  );
  expect(container.textContent).toContain('Back to People');
  expect(listeners.size).toBe(1);
  act(() => {
    for (const listener of listeners) listener();
  });
  await act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Back to People')!.click(),
  );
  expect(page).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain('Fresh Ana');
  expect(container.textContent).not.toContain('Ana Silva');
});

it('pages People 50 at a time, returns to the same page and person after Back, and a filter change starts on page 1', async () => {
  const everyone = Array.from({ length: 120 }, (_v, i) => ({
    ...person,
    id: `p${i}`,
    displayName: `Person ${String(i).padStart(3, '0')}`,
  }));
  // Like the database: counts come with a first page, or when asked for.
  const page = vi.fn(async (opts: { limit: number; cursor?: string; filter?: ContactFilter; counts?: boolean }) => {
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const end = Math.min(everyone.length, start + opts.limit);
    return {
      items: opts.filter === 'services' ? [service] : everyone.slice(start, end),
      nextCursor: opts.filter !== 'services' && end < everyone.length ? String(end) : null,
      ...(!opts.cursor || opts.counts
        ? { total: opts.filter === 'services' ? 1 : 120, counts: { all: 121, people: 120, services: 1 } }
        : {}),
    };
  });
  setBriefForTests({ listContactsPage: page, onSourceDataChanged: () => () => {} });
  function Detail(): React.ReactElement {
    const navigate = useNavigate();
    return React.createElement('button', { onClick: () => navigate(-1) }, 'Back to list');
  }
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'paged' }] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, { path: '/contacts', element: React.createElement(ContactListPage) }),
          React.createElement(Route, { path: '/contact/:id', element: React.createElement(Detail) }),
        ),
      ),
    );
  });
  await act(async () => {});
  const label = () => container.querySelector('[data-testid="page-label"]')?.textContent;
  const rows = () => container.querySelectorAll('[data-testid="people-list"] [data-row-id]');
  expect([rows().length, label()]).toEqual([50, 'Page 1 of 3 · 1–50 of 120 people']);
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.click());
  await act(async () => {});
  expect([rows().length, label(), rows()[0]?.getAttribute('data-row-id')]).toEqual([
    50,
    'Page 2 of 3 · 51–100 of 120 people',
    'p50',
  ]);
  // Page 2 came without counts; the list keeps page 1's.
  expect(page).toHaveBeenLastCalledWith({ limit: 50, cursor: '50', filter: 'people', status: 'known' });
  expect(container.querySelector('[data-testid="people-count-heading"]')?.textContent).toBe('120 people');
  await act(async () => container.querySelector<HTMLAnchorElement>('[data-contact-id="p62"]')!.click());
  await act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Back to list')!.click(),
  );
  await act(async () => {});
  expect(label()).toBe('Page 2 of 3 · 51–100 of 120 people');
  // Back restored page 2 directly, with no counts yet: it asks for them.
  expect(page).toHaveBeenLastCalledWith({ limit: 50, cursor: '50', filter: 'people', status: 'known', counts: true });
  expect(container.querySelector('[data-testid="people-count-heading"]')?.textContent).toBe('120 people');
  expect(document.activeElement?.getAttribute('data-contact-id')).toBe('p62');
  const services = [...container.querySelectorAll('button')].find((button) =>
    button.textContent?.startsWith('Services'),
  )!;
  await act(async () => {
    services.click();
  });
  await act(async () => {});
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'services', status: 'known' });
  expect(label()).toBe('Page 1 of 1 · 1–1 of 1 service');
});

it('an import keeps a later People page and offers Refresh; a Contact decision starts on page 1', async () => {
  // Like the preload: every subscriber hears every change.
  const listeners = new Set<(change: { accountId: string; sequence: number }) => void>();
  const emit = (change: { accountId: string; sequence: number }): void => {
    for (const listener of listeners) listener(change);
  };
  let prefix = 'Old';
  const page = vi.fn(async (opts: { limit: number; cursor?: string }) => {
    const start = opts.cursor ? Number(opts.cursor) : 0;
    return {
      items: Array.from({ length: 50 }, (_v, i) => ({
        ...person,
        id: `p${start + i}`,
        displayName: `${prefix} ${String(start + i).padStart(3, '0')}`,
      })),
      nextCursor: start < 50 ? String(start + 50) : null,
      total: 100,
      counts: { all: 100, people: 100, services: 0 },
    };
  });
  setBriefForTests({
    listContactsPage: page,
    onSourceDataChanged: (callback: typeof emit) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'imports' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.click());
  const label = () => container.querySelector('[data-testid="page-label"]')?.textContent;
  expect(label()).toContain('Page 2 of 2');
  prefix = 'New';
  const calls = page.mock.calls.length;
  await act(async () => emit({ accountId: 'gmail-account', sequence: 1 }));
  expect([
    label()?.startsWith('Page 2 of 2'),
    container.textContent?.includes('Old 050'),
    container.textContent?.includes('Contacts changed.'),
  ]).toEqual([true, true, true]);
  expect(page.mock.calls.length).toBe(calls);
  await act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Refresh')!.click(),
  );
  expect([
    label()?.startsWith('Page 2 of 2'),
    container.textContent?.includes('New 050'),
    container.textContent?.includes('Contacts changed.'),
  ]).toEqual([true, true, false]);
  // The import may have changed the counts too, so Refresh asks for them.
  expect(page).toHaveBeenLastCalledWith({ limit: 50, cursor: '50', filter: 'people', status: 'known', counts: true });
  await act(async () => emit({ accountId: 'contacts', sequence: 2 }));
  await act(async () => {});
  expect(label()?.startsWith('Page 1 of 2')).toBe(true);
});

it('a counts reply requested before an import does not stop the next Refresh asking for counts', async () => {
  const listeners = new Set<(change: { accountId: string; sequence: number }) => void>();
  const emit = (change: { accountId: string; sequence: number }): void => {
    for (const listener of listeners) listener(change);
  };
  let hold: ((value: unknown) => void) | undefined;
  const page = vi.fn((opts: { limit: number; cursor?: string; counts?: boolean }) => {
    const start = opts.cursor ? Number(opts.cursor) : 0;
    const reply = {
      items: Array.from({ length: 50 }, (_v, i) => ({
        ...person,
        id: `p${start + i}`,
        displayName: `P ${String(start + i).padStart(3, '0')}`,
      })),
      nextCursor: start < 50 ? String(start + 50) : null,
      ...(!opts.cursor || opts.counts ? { total: 100, counts: { all: 100, people: 100, services: 0 } } : {}),
    };
    return opts.cursor && opts.counts && !hold
      ? new Promise((resolve) => {
          hold = () => resolve(reply);
        })
      : Promise.resolve(reply);
  });
  setBriefForTests({
    listContactsPage: page,
    onSourceDataChanged: (callback: typeof emit) => {
      listeners.add(callback);
      return () => {
        listeners.delete(callback);
      };
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'counts-race' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.click());
  await act(async () => emit({ accountId: 'mail', sequence: 1 }));
  // Refresh asks for counts; a second import lands while that read is in flight.
  await act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Refresh')!.click(),
  );
  await act(async () => emit({ accountId: 'mail', sequence: 2 }));
  await act(async () => hold!(undefined));
  await act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === 'Refresh')!.click(),
  );
  expect(page).toHaveBeenLastCalledWith({ limit: 50, cursor: '50', filter: 'people', status: 'known', counts: true });
});

it("shows an all-day last interaction as its own date, whatever the viewer's zone", async () => {
  const key = allDayKey('2026-10-03');
  const allDayPerson: ContactSummary = { ...person, id: 'a', lastInteractionAt: key, lastInteractionAllDay: true };
  setBriefForTests({
    listContactsPage: async () => ({
      items: [allDayPerson],
      nextCursor: null,
      total: 1,
      counts: { all: 1, people: 1, services: 0 },
    }),
    onSourceDataChanged: () => () => {},
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'all-day' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => {});
  const time = container.querySelector('.brief-people__cell-last time')!;
  expect(time.getAttribute('datetime')).toBe('2026-10-03');
  // The one list-date rule (docs/DESIGN.md "Dates and times"): the date alone, from the key, never shifted.
  expect(time.textContent).toBe(formatListDate(key, true, Date.now()));
});

it('draws no unbuilt People feature: no roadmap line, Ask box, health or favorite control', async () => {
  setBriefForTests({
    listContactsPage: async () => ({
      items: [person, { ...person, id: 'b', displayName: 'Bea' }],
      nextCursor: null,
      total: 2,
      counts: { all: 2, people: 2, services: 0 },
    }),
    onSourceDataChanged: () => () => {},
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'not-yet' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => {});
  expect(container.querySelectorAll('.contact-list__item')).toHaveLength(2);
  expect(container.querySelector('.contact-list__health')).toBeNull();
  expect(container.querySelector('.contact-list__favorite')).toBeNull();
  expect(container.textContent).not.toContain('Not in Brief yet');
  expect(container.textContent).not.toContain('Ask about people');
  expect(container.querySelector('.brief-draft')).toBeNull();
  // The dek counts what the list holds; New contact is the one Primary action.
  expect(container.querySelector('[data-testid="people-dek"]')?.textContent).toBe('2 people and 0 services');
  // Identities is a ghost link beside New contact; the People tools disclosure is gone (restructure-people-three-tabs).
  const identities = container.querySelector<HTMLAnchorElement>('[data-testid="people-identities"]')!;
  expect(identities.className).toContain('brief-ui-button--ghost');
  expect(identities.getAttribute('href')).toBe('/contacts/identities');
  expect(container.querySelector('[data-testid="people-tools"]')).toBeNull();
  expect(
    container.querySelector('[role="group"][aria-label="Which Contacts to show"] [aria-pressed="true"]')?.textContent,
  ).toBe('People');
  // A row shows its attention and changes none: its one control is Manage attention.
  const first = container.querySelector('.contact-list__item')!;
  // The attention cell is a button only so that its tooltip opens on keyboard focus.
  expect([...first.querySelectorAll('button')].map((b) => b.className)).toEqual(
    first.querySelector('.brief-people__attention') ? ['brief-people__attention'] : [],
  );
  expect(first.querySelector('[data-testid="people-manage-attention"]')?.getAttribute('href')).toBe(
    '/contacts?view=attention&focus=contact%3A' + first.getAttribute('data-row-id'),
  );
});

it('marks People pending from a saved decision until the Contacts change, then re-reads the list', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  let regrouped = false;
  const page = vi.fn(async () => ({
    items: regrouped ? [person, { ...person, id: 'q', displayName: 'Ana S. (work)' }] : [person],
    nextCursor: null,
    total: regrouped ? 2 : 1,
    counts: { all: regrouped ? 2 : 1, people: regrouped ? 2 : 1, services: 0 },
  }));
  setBriefForTests({
    listContactsPage: page,
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'pending-decision' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => {});
  expect(container.querySelector('[data-testid="people-decision-pending"]')).toBeNull();
  // The Contact page saved a split of Ana: People shows it pending, not as the current grouping.
  await act(async () => markContactDecisionPending(['p']));
  expect(container.querySelector('[data-testid="people-decision-pending"]')?.textContent).toContain(
    'Your change is saved',
  );
  expect(container.querySelector('[data-row-id="p"]')?.textContent).toContain('Change saved, regrouping');
  regrouped = true;
  await act(async () => {
    for (const notify of [...subscribers]) notify({ accountId: 'contacts', sequence: 1 });
  });
  await act(async () => {});
  expect(container.querySelector('[data-testid="people-decision-pending"]')).toBeNull();
  expect(container.querySelector('[data-row-id="p"]')?.textContent).not.toContain('regrouping');
  expect(container.textContent).toContain('Ana S. (work)');
});

// Value: protects=only the regrouping's Contacts change ends a pending decision: an import committing in another source meanwhile (the common case, the worker is importing) leaves the mark, and the Contact page's corrections, held; fails_when=the pending store clears on any source change, so a Gmail page committed before the pass re-enables corrections on the old grouping; why_new=the pending store is new (refactoring-roadmap-2026-10 D8) and its one test fires only a Contacts change; seam=the page with a fake brief()
it('keeps a decision pending through another source’s change, until the Contacts change', async () => {
  const subscribers = new Set<(change: { accountId: string; sequence: number }) => void>();
  setBriefForTests({
    listContactsPage: vi.fn(async () => ({
      items: [person],
      nextCursor: null,
      total: 1,
      counts: { all: 1, people: 1, services: 0 },
    })),
    onSourceDataChanged: (callback: (change: { accountId: string; sequence: number }) => void) => {
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
  });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [{ pathname: '/contacts', search: '?view=all', key: 'pending-other-source' }] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => {});
  await act(async () => markContactDecisionPending(['p']));
  const notify = async (accountId: string, sequence: number): Promise<void> => {
    await act(async () => {
      for (const callback of [...subscribers]) callback({ accountId, sequence });
    });
    await act(async () => {});
  };
  await notify('gmail-account', 1);
  expect(container.querySelector('[data-testid="people-decision-pending"]')).not.toBeNull();
  expect(container.querySelector('[data-row-id="p"]')?.textContent).toContain('Change saved, regrouping');
  await notify('contacts', 2);
  expect(container.querySelector('[data-testid="people-decision-pending"]')).toBeNull();
  expect(container.querySelector('[data-row-id="p"]')?.textContent).not.toContain('regrouping');
});

it('starts the Recent first list again when its continuation is refused as changed', async () => {
  const page = vi.fn(async (opts: { cursor?: string }) => {
    if (opts.cursor) throw new Error('contacts-changed');
    return {
      items: Array.from({ length: 50 }, (_v, i) => ({ ...person, id: `p${i}`, displayName: `Person ${i}` })),
      nextCursor: 'next',
      total: 60,
      counts: { all: 60, people: 60, services: 0 },
    };
  });
  setBriefForTests({ listContactsPage: page, onSourceDataChanged: () => () => {} });
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/contacts?view=all&order=recent'] },
        React.createElement(ContactListPage),
      ),
    );
  });
  await act(async () => {});
  await act(async () => container.querySelector<HTMLButtonElement>('[data-testid="page-next"]')!.click());
  await act(async () => {});
  await act(async () => {});
  // The refused continuation is followed by a fresh first page, and the list says why it moved.
  expect(page).toHaveBeenLastCalledWith({ limit: 50, filter: 'people', status: 'known', order: 'recent' });
  expect(container.textContent).toContain('Contacts changed. The list starts again on page 1.');
  expect(container.textContent).not.toContain('Could not load People');
});
