// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  ContactUpcomingEvent,
  ContactUpcomingOptions,
  ContactUpcomingPage,
} from '../../../../shared/web/types.js';
import { setBriefForTests } from '../../lib/brief.js';
import { ContactUpcomingEvents } from './ContactUpcomingEvents.js';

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
  vi.restoreAllMocks();
});

const event = (index: number): ContactUpcomingEvent => ({
  recordId: `calendar:${index}`,
  source: 'google-calendar' as const,
  accountId: 'calendar',
  accountLabel: 'Work calendar',
  accountEnabled: false,
  accountPhase: 'idle',
  lastError: null,
  title: `Event ${index}`,
  start: Date.UTC(2030, 3, index + 1, 12),
  end: Date.UTC(2030, 3, index + 1, 13),
  allDay: false,
  startDate: null,
  endDate: null,
  floating: false,
  location: null,
  attendeeParties: [],
  attendees: [],
});
const region = () => host.querySelector('[data-testid="contact-upcoming-events"]');
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find((control) => {
    const label = Array.from(control.childNodes)
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
      .trim();
    return label === name;
  })!;
const click = (name: string) => act(async () => button(name).click());
const render = (contactId = 'jonas', sourceRevision = 0, collapsed = false, onCollapsedChange = vi.fn()) =>
  act(async () =>
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(ContactUpcomingEvents, {
          contactId,
          sourceRevision,
          collapsed,
          onCollapsedChange,
        }),
      ),
    ),
  );

it('retains the event title and time in the collapsed disclosure without reading again', async () => {
  const read = vi.fn().mockResolvedValue({ items: [event(1)], nextCursor: 'more' });
  const change = vi.fn();
  setBriefForTests({ listContactUpcomingEvents: read });
  await render('jonas', 0, false, change);
  const toggle = () => region()?.querySelector<HTMLButtonElement>('button[aria-expanded]') ?? null;
  expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
  expect(region()?.querySelector('a')).not.toBeNull();
  await act(async () => toggle()?.click());
  expect(change).toHaveBeenCalledWith(true);
  await render('jonas', 0, true, change);
  expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
  expect(toggle()?.textContent).toContain('Event 1');
  expect(toggle()?.textContent).toContain('Apr');
  expect(region()?.querySelector('a')).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it('shows a pending read, then removes the region for a successful empty result', async () => {
  let finish!: (value: { items: []; nextCursor: null }) => void;
  const read = vi.fn(() => new Promise<{ items: []; nextCursor: null }>((resolve) => (finish = resolve)));
  setBriefForTests({ listContactUpcomingEvents: read });
  await render();
  expect(region()?.textContent).toContain('Loading upcoming events');
  await act(async () => finish({ items: [], nextCursor: null }));
  expect(region()).toBeNull();
});

it('reports failure, retries and keeps a held row with a stale notice when refresh fails', async () => {
  const read = vi
    .fn()
    .mockRejectedValueOnce(new Error('reader failed'))
    .mockResolvedValueOnce({ items: [event(1)], nextCursor: null })
    .mockRejectedValueOnce(new Error('refresh failed'));
  setBriefForTests({
    listContactUpcomingEvents: read,
    listConnectorStatus: async () => [{ id: 'google-calendar', accounts: [{ id: 'calendar', state: 'paused' }] }],
  });
  await render();
  expect(region()?.textContent).toContain('Could not load upcoming events');
  await click('Retry');
  expect(region()?.textContent).toContain('Event 1');
  expect(region()?.textContent).toContain('Sync paused, kept locally');
  await render('jonas', 1);
  expect(region()?.textContent).toContain('Event 1');
  expect(region()?.textContent).toContain('Showing what was last loaded');
});

it('shows unavailable calendar access on an enabled account with a held event', async () => {
  setBriefForTests({
    listContactUpcomingEvents: async () => ({ items: [{ ...event(1), accountEnabled: true }], nextCursor: null }),
    listConnectorStatus: async () => [
      { id: 'google-calendar', accounts: [{ id: 'calendar', state: 'reconnect-needed' }] },
    ],
  });
  await render();
  expect(region()?.textContent).toContain('Calendar access unavailable, kept locally');
});

// source-today "Calendar occurrences stay distinct by source and account": denied or unavailable acquisition stays
// explicit in the upcoming events of a Contact. With Today gone (add-inbox-priorities D12) this is the only renderer
// surface that names a denied calendar on a held event, so every such account state is pinned here.
it.each([
  ['apple-calendar', 'permission-denied'],
  ['apple-calendar', 'sign-in-needed'],
  ['google-calendar', 'permission-denied'],
  ['google-calendar', 'reconnect-needed'],
  ['google-calendar', 'sign-in-needed'],
  ['google-calendar', 'sign-in-again'],
  ['google-calendar', 'needs-update'],
] as const)('marks a held %s event whose account is %s as calendar access unavailable', async (source, state) => {
  setBriefForTests({
    listContactUpcomingEvents: async () => ({
      items: [{ ...event(1), source, accountEnabled: true }],
      nextCursor: null,
    }),
    listConnectorStatus: async () => [
      { id: 'apple-calendar', accounts: source === 'apple-calendar' ? [{ id: 'calendar', state }] : [] },
      { id: 'google-calendar', accounts: source === 'google-calendar' ? [{ id: 'calendar', state }] : [] },
    ],
  });
  await render();
  const row = region()?.querySelector('li');
  expect(row?.textContent).toContain('Event 1');
  expect(row?.textContent).toContain('Calendar access unavailable, kept locally');
  expect(row?.textContent).not.toContain('Sync off, kept locally');
});

it('pages in one snapshot, then starts page 1 of a new snapshot after a source change', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const read = vi
    .fn<(id: string, options: ContactUpcomingOptions) => Promise<ContactUpcomingPage>>()
    .mockResolvedValueOnce({ items: [event(1)], nextCursor: 'summary' })
    .mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => event(i + 1)), nextCursor: 'page-2' })
    .mockResolvedValueOnce({ items: Array.from({ length: 11 }, (_, i) => event(i + 51)), nextCursor: null })
    .mockResolvedValueOnce({ items: [event(2)], nextCursor: null });
  setBriefForTests({
    listContactUpcomingEvents: read,
  });
  await render();
  expect(region()?.querySelectorAll('a')).toHaveLength(1);
  expect(region()?.querySelector('a')?.getAttribute('href')).toContain('calendar%3A1');
  await click('Load more upcoming events');
  expect(region()?.querySelectorAll('a')).toHaveLength(50);
  expect(region()?.querySelector('a')?.textContent).toContain('Event 1');
  await click('Next');
  expect(region()?.querySelectorAll('a')).toHaveLength(11);
  expect(region()?.querySelector('a')?.textContent).toContain('Event 51');
  expect(read.mock.calls.map(([, options]) => [options.limit, options.now, options.cursor])).toEqual([
    [1, 1000, undefined],
    [50, 1000, undefined],
    [50, 1000, 'page-2'],
  ]);
  clock.mockReturnValue(2000);
  await render('jonas', 1);
  expect(read).toHaveBeenLastCalledWith('jonas', expect.objectContaining({ limit: 50, now: 2000 }));
  expect(read.mock.lastCall?.[1]).not.toHaveProperty('cursor');
  expect(region()?.querySelector('a')?.textContent).toContain('Event 2');
});

it('discards a late response after the Contact changes', async () => {
  let finish!: (value: { items: ReturnType<typeof event>[]; nextCursor: null }) => void;
  const read = vi
    .fn()
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    .mockResolvedValueOnce({ items: [event(2)], nextCursor: null });
  setBriefForTests({ listContactUpcomingEvents: read });
  await render();
  await render('ana');
  await act(async () => finish({ items: [event(1)], nextCursor: null }));
  expect(region()?.textContent).toContain('Event 2');
  expect(region()?.textContent).not.toContain('Event 1');
});
