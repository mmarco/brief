// @vitest-environment jsdom
import { it, expect, afterEach, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { GoogleCalendarDetailView, calendarParty } from './CalendarDetail';
import type { GoogleCalendarDetail } from '../../../../shared/web/sourceInspection';
import { AppleCalendarDetailView } from './AppleCalendarDetail';
import type { AppleCalendarDetail } from '../../../../shared/web/sourceInspection';
import { allDayKey } from '../../../../shared/web/allDayDate';
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined, container: HTMLDivElement;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
});

const detail = (over: Partial<GoogleCalendarDetail> = {}): GoogleCalendarDetail => ({
  id: 'r1',
  source: 'google-calendar',
  accountId: 'a',
  accountLabel: 'me@example.com',
  title: 'Planning',
  preview: '',
  timestamp: Date.parse('2026-09-19T13:00:00Z'),
  context: 'work',
  bodyMd: 'Agenda',
  bodyStatus: 'ok',
  bodyFormat: 'html',
  enabled: true,
  fields: [{ label: 'Event ID', value: 'evt1' }],
  calendar: { id: 'primary', name: 'Work', timeZone: 'America/New_York', primary: true },
  when: {
    allDay: false,
    start: Date.parse('2026-09-19T13:00:00Z'),
    end: Date.parse('2026-09-19T14:00:00Z'),
    startDate: null,
    endDate: null,
    startZone: 'America/New_York',
    endZone: 'Europe/London',
  },
  status: 'confirmed',
  cancelledAt: null,
  eventType: 'default',
  recurrence: { seriesId: 's', originalStart: '2026-09-19T13:00:00Z', rules: ['RRULE:FREQ=WEEKLY;BYDAY=SA'] },
  participants: [
    {
      role: 'organizer',
      name: 'Boss',
      address: 'boss@acme.test',
      self: false,
      resource: false,
      optional: false,
      response: 'accepted',
      comment: null,
      additionalGuests: null,
      contact: null,
    },
    {
      role: 'attendee',
      name: null,
      address: 'room-1@resource.calendar.google.com',
      self: false,
      resource: true,
      optional: false,
      response: 'accepted',
      comment: null,
      additionalGuests: null,
      contact: null,
    },
    {
      role: 'attendee',
      name: null,
      address: 'me@example.com',
      self: true,
      resource: false,
      optional: true,
      response: 'declined',
      comment: 'Away',
      additionalGuests: 1,
      contact: null,
    },
  ],
  attendeesOmitted: true,
  location: 'Room 4',
  conference: { name: 'Google Meet', uri: 'https://meet.google.com/x' },
  attachments: [
    { title: 'Doc', url: 'https://drive.google.com/1', mimeType: 'application/pdf' },
    { title: 'Odd', url: 'javascript:alert(1)', mimeType: null },
  ],
  transparency: null,
  visibility: null,
  deepLinkUri: 'https://www.google.com/calendar/event?eid=1',
  ...over,
});
function mount(d: GoogleCalendarDetail) {
  const open = vi.fn();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(GoogleCalendarDetailView, { detail: d, onOpenExternal: open }),
      ),
    ),
  );
  return open;
}
const text = (id: string) => container.querySelector(`[data-testid="${id}"]`)?.textContent ?? null;
// A button's own words, without an aria-hidden icon's ligature ("Open in …" carries open_in_new).
const words = (b: Element): string =>
  Array.from(b.childNodes)
    .filter((n) => !(n instanceof HTMLElement && n.getAttribute('aria-hidden') === 'true'))
    .map((n) => n.textContent)
    .join('');
const button = (label: string) => Array.from(container.querySelectorAll('button')).find((b) => words(b) === label);

it('puts the actual event facts before attendees and description, with linked files after the notes', () => {
  mount(detail());
  const when = container.querySelector('[data-testid="calendar-when"]');
  const location = container.querySelector('[data-testid="calendar-location"]');
  const attendees = container.querySelector('[data-testid="calendar-attendees"]');
  const description = container.querySelector('[data-testid="calendar-description"]');
  const files = container.querySelector('[data-testid="calendar-attachments"]');
  expect(when && location && attendees && description && files).toBeTruthy();
  expect(when!.compareDocumentPosition(location!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(location!.compareDocumentPosition(attendees!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(attendees!.compareDocumentPosition(description!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(description!.compareDocumentPosition(files!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(container.querySelector('details.content-inspector__metadata')?.hasAttribute('open')).toBe(false);
});

it('renders only held HTTPS meeting and file destinations as actionable controls', () => {
  const open = mount(detail({ conference: { name: 'Dial-in', uri: 'javascript:alert(1)' } }));
  expect(container.querySelector('[data-testid="calendar-conference"] button')).toBeNull();
  expect(container.querySelector('[data-testid="calendar-attachments"]')?.textContent).toContain('Odd');
  expect(container.querySelectorAll('[data-testid="calendar-attachments"] button')).toHaveLength(1);
  expect(open).not.toHaveBeenCalled();
});

it('shows the calendar, both zones, the series rule, roles with responses and the omitted-attendees note', () => {
  mount(detail());
  expect(container.textContent).toContain('Work');
  expect(text('calendar-zones')).toBe('Time zones: America/New_York → Europe/London');
  expect(text('calendar-recurrence')).toContain('RRULE:FREQ=WEEKLY;BYDAY=SA');
  expect(container.textContent).toContain('Boss <boss@acme.test> · accepted');
  expect(container.textContent).toContain('room-1@resource.calendar.google.com · accepted · room');
  expect(container.textContent).toContain('Me · declined · optional · +1 guests · “Away”');
  expect(container.textContent).not.toContain('me@example.com · declined');
  expect(
    Array.from(container.querySelectorAll('span[title]'))
      .find((s) => s.textContent === 'Me')
      ?.getAttribute('title'),
  ).toBe('me@example.com');
  expect(text('calendar-attendees-omitted')).toContain('not complete');
  expect(text('calendar-cancelled')).toBeNull();
});

it('says a cancelled occurrence was cancelled and when Brief learned it, keeping its details', () => {
  mount(detail({ status: 'cancelled', cancelledAt: Date.parse('2026-09-20T08:00:00Z') }));
  expect(text('calendar-cancelled')).toContain('Google reported this occurrence cancelled');
  expect(container.querySelector('h1')!.textContent).toBe('Planning');
  expect(container.textContent).toContain('Cancelled');
});

it('opens only https links on click, and shows anything else as text', () => {
  const open = mount(detail());
  act(() => button('Join')!.click());
  act(() => container.querySelector<HTMLButtonElement>('[data-testid="calendar-attachments"] button')!.click());
  act(() => button('Open in Google Calendar')!.click());
  expect(open.mock.calls.map((c) => c[0])).toEqual([
    'https://meet.google.com/x',
    'https://drive.google.com/1',
    'https://www.google.com/calendar/event?eid=1',
  ]);
  expect(container.querySelectorAll('[data-testid="calendar-attachments"] button')).toHaveLength(1);
  expect(text('calendar-attachments')).toContain('javascript:alert(1)');
  act(() => root!.unmount());
  container.remove();
  const open2 = mount(detail({ deepLinkUri: 'http://insecure.test', conference: { name: null, uri: 'tel:+1' } }));
  expect(button('Open in Google Calendar')).toBeUndefined();
  expect(button('Join')).toBeUndefined();
  expect(text('calendar-conference')).toContain('tel:+1');
  expect(open2).not.toHaveBeenCalled();
});

// Value: protects=a party a Contact holds reads as that Contact and opens its page, unnamed ones stay quiet; fails_when=PartyName drops the link, href or hover text; why_new=no renderer test covered a non-null contact; seam=none
it('names an attendee by their verified Contact, linking to it with the address on hover, and keeps unnamed or unverified Contacts as recorded', () => {
  const participants: GoogleCalendarDetail['participants'] = [
    {
      role: 'organizer',
      name: 'Boss',
      address: 'boss@acme.test',
      self: false,
      resource: false,
      optional: false,
      response: 'accepted',
      comment: null,
      additionalGuests: null,
      contact: { id: 'c/1', name: 'Dana Boss', verified: true },
    },
    {
      role: 'attendee',
      name: null,
      address: 'x@acme.test',
      self: false,
      resource: false,
      optional: false,
      response: null,
      comment: null,
      additionalGuests: null,
      contact: { id: 'c2', name: null, verified: false },
    },
    {
      role: 'attendee',
      name: 'Dana Boss',
      address: 'eve@evil.test',
      self: false,
      resource: false,
      optional: false,
      response: null,
      comment: null,
      additionalGuests: null,
      contact: { id: 'c/1', name: 'Dana Boss', verified: false },
    },
  ];
  mount(detail({ participants }));
  const links = Array.from(container.querySelectorAll<HTMLAnchorElement>('a.content-inspector__person'));
  expect(
    links.map((a) => [
      a.textContent,
      a.getAttribute('href'),
      a.getAttribute('title'),
      a.classList.contains('content-inspector__person--unnamed'),
    ]),
  ).toEqual([
    ['Dana Boss', '/contact/c%2F1', 'Boss <boss@acme.test>', false],
    ['x@acme.test', '/contact/c2', null, true],
    // A name the sender wrote never stands alone: the address stays in view.
    ['Dana Boss <eve@evil.test>', '/contact/c%2F1', null, true],
  ]);
  expect(container.textContent).toContain('Dana Boss · accepted');
  expect(container.textContent).not.toContain('boss@acme.test');
});

it('labels parties without inventing names', () => {
  expect(
    calendarParty({
      role: 'creator',
      name: null,
      address: 'x@y.test',
      self: false,
      resource: false,
      optional: false,
      response: null,
      comment: null,
      additionalGuests: null,
      contact: null,
    }),
  ).toEqual(['Created by', { text: 'x@y.test', contact: null, hint: null, note: null }]);
});

it("heads an all-day occurrence with its date alone, not a time in the viewer's zone", () => {
  const key = allDayKey('2026-10-03');
  mount(
    detail({
      timestamp: key,
      when: {
        allDay: true,
        start: null,
        end: null,
        startDate: '2026-10-03',
        endDate: '2026-10-04',
        startZone: null,
        endZone: null,
      },
    }),
  );
  const header = container.querySelector('.content-detail__header')!.textContent ?? '';
  expect(header).toContain('Sat, Oct 3, 2026 · All day');
  expect(header).not.toContain(new Date(key).toLocaleString());
});

it('uses the shared Markdown viewer for each stored context and partial agenda', () => {
  for (const context of ['personal', 'work', 'ambiguous'] as const) {
    mount(
      detail({
        context,
        bodyStatus: 'partial',
        bodyMd: '# Agenda\n\n| Item | Owner |\n| --- | --- |\n| **Plan** | Anna |',
      }),
    );
    expect(container.querySelector('.markdown-viewer h1')?.textContent).toBe('Agenda');
    expect(container.querySelector('.markdown-viewer table strong')?.textContent).toBe('Plan');
    expect(text('content-body-notice-partial')).toContain('incomplete');
    act(() => root!.unmount());
    container.remove();
    root = undefined;
  }
});

it('wires an Apple Calendar body to the same viewer without fixture acquisition', () => {
  const google = detail();
  const apple: AppleCalendarDetail = {
    id: google.id,
    source: 'apple-calendar',
    accountId: 'a',
    accountLabel: 'Calendar',
    title: 'Planning',
    preview: '',
    timestamp: google.timestamp,
    context: 'personal',
    enabled: false,
    fields: [],
    bodyStatus: 'ok',
    bodyFormat: 'html',
    bodyMd: '## Apple agenda\n\n- [x] Confirm\n\n> Notes',
    calendar: { id: 'c', name: 'Personal', kind: 'local', subscribed: false },
    when: google.when,
    floating: false,
    status: 'confirmed',
    cancelledAt: null,
    removedAt: null,
    availability: 'busy',
    recurrence: null,
    participants: [],
    location: null,
    structuredLocation: null,
    deepLinkUri: null,
  };
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root!.render(
      React.createElement(MemoryRouter, null, React.createElement(AppleCalendarDetailView, { detail: apple })),
    ),
  );
  expect(container.querySelector('.markdown-viewer h2')?.textContent).toBe('Apple agenda');
  expect(container.querySelector<HTMLInputElement>('input[type="checkbox"]')?.disabled).toBe(true);
  expect(container.querySelector('blockquote')?.textContent).toContain('Notes');
});
