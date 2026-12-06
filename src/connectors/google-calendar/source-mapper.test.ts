import { describe, expect, it } from 'vitest';
import {
  calendarSnapshot,
  cancelledPayload,
  mapGoogleCalendarEvent,
  validateCalendarListEntry,
  validateEvent,
  validateSeries,
  type GcalEvent,
  type MapContext,
} from './source-mapper';
import { validatePayload } from '../../source/contract';
import { GoogleCalendarError } from './errors';
import { allDayKey } from '../../shared/web/allDayDate';

const ME = 'me@example.com';
const ctx = (over: Partial<MapContext> = {}): MapContext => ({
  calendarId: 'primary@example.com',
  calendar: calendarSnapshot(
    validateCalendarListEntry({
      id: 'primary@example.com',
      summary: 'Me',
      timeZone: 'America/New_York',
      accessRole: 'owner',
      primary: true,
    }),
  ),
  accountKey: ME,
  workDomains: ['acme.test'],
  series: null,
  ...over,
});
const event = (over: Record<string, unknown> = {}): GcalEvent =>
  validateEvent({
    id: 'evt1',
    status: 'confirmed',
    etag: '"1"',
    htmlLink: 'https://www.google.com/calendar/event?eid=abc',
    created: '2026-09-01T10:00:00Z',
    updated: '2026-09-02T10:00:00Z',
    summary: 'Planning',
    start: { dateTime: '2026-09-19T09:00:00-04:00', timeZone: 'America/New_York' },
    end: { dateTime: '2026-09-19T15:00:00+01:00', timeZone: 'Europe/London' },
    organizer: { email: ME, self: true },
    attendees: [{ email: ME, self: true, responseStatus: 'accepted' }],
    ...over,
  });
function mapped(e: GcalEvent, c: MapContext = ctx()) {
  const p = mapGoogleCalendarEvent(e, c);
  expect(p).not.toBeNull();
  validatePayload(p, 'google-calendar');
  return p!;
}

describe('validators', () => {
  it('rejects wrong types and a timed entry without a start, and ignores unknown fields', () => {
    for (const bad of [
      { id: '' },
      { id: 1 },
      { id: 'x', summary: 5, start: { date: '2026-01-01' } },
      { id: 'x', status: 'moved', start: { date: '2026-01-01' } },
      { id: 'x' },
      { id: 'x', start: { date: '2026-01-01', dateTime: '2026-01-01T00:00:00Z' } },
      { id: 'x', start: { date: '2026-01-01' }, attendees: [{ email: 'a@b', optional: 'yes' }] },
      { id: 'x', start: { date: '2026-01-01' }, attendees: [{ email: 'a@b', additionalGuests: -2 }] },
      { id: 'x', start: { date: '2026-01-01' }, recurrence: 'RRULE' },
      { id: 'x', start: { date: '2026-01-01' }, attachments: [{ fileUrl: 3 }] },
    ])
      expect(() => validateEvent(bad), JSON.stringify(bad)).toThrow(GoogleCalendarError);
    expect(validateEvent({ id: 'x', status: 'cancelled' }).id).toBe('x');
    const withExtra = validateEvent({ id: 'x', start: { date: '2026-01-01' }, gadget: { secret: 1 } });
    expect(mapGoogleCalendarEvent(withExtra, ctx())).not.toHaveProperty('gadget');
    expect(() => validateCalendarListEntry({ id: 'c' })).toThrow(GoogleCalendarError);
    expect(() => validateSeries({ id: 'other', recurrence: [] }, 's')).toThrow(GoogleCalendarError);
    expect(
      validateSeries({ id: 's', recurrence: ['RRULE:FREQ=WEEKLY'], updated: '2026-09-01T00:00:00Z' }, 's'),
    ).toEqual({ recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: Date.UTC(2026, 8, 1) });
  });
});

describe('mapGoogleCalendarEvent', () => {
  it('keeps both instants and both zones of an event whose zones differ, ordered by its start', () => {
    const p = mapped(event());
    expect(p.nativeKey).toBe(JSON.stringify(['primary@example.com', 'evt1']));
    expect(p.start).toEqual({ instant: Date.UTC(2026, 8, 19, 13), date: null, timeZone: 'America/New_York' });
    expect(p.end).toEqual({ instant: Date.UTC(2026, 8, 19, 14), date: null, timeZone: 'Europe/London' });
    expect(p.timestamp).toBe(Date.UTC(2026, 8, 19, 13));
    expect(p.allDay).toBe(false);
    // Calendar opens an event link in the browser's default Google account unless `authuser` names this one.
    expect(p.deepLink).toBe('https://www.google.com/calendar/event?eid=abc&authuser=me%40example.com');
    expect(p.providerRevision).toBe('"1"');
  });

  it("stores all-day dates as dates and orders them by the date key, whatever the calendar's or the Mac's zone", () => {
    const e = event({ start: { date: '2026-09-19' }, end: { date: '2026-09-22' } });
    const p = mapped(e);
    expect(p.allDay).toBe(true);
    expect(p.start).toEqual({ instant: null, date: '2026-09-19', timeZone: null });
    expect(p.end).toEqual({ instant: null, date: '2026-09-22', timeZone: null });
    expect(p.timestamp).toBe(allDayKey('2026-09-19'));
    for (const timeZone of ['America/Los_Angeles', 'Europe/Lisbon', 'Asia/Tokyo', null]) {
      const other = mapped(e, ctx({ calendar: { ...ctx().calendar, timeZone } }));
      expect(other.start.date).toBe('2026-09-19');
      expect(other.timestamp).toBe(allDayKey('2026-09-19'));
    }
  });

  it('orders a timed occurrence by its start instant, unchanged', () => {
    const p = mapped(
      event({ start: { dateTime: '2026-09-28T10:00:00-07:00' }, end: { dateTime: '2026-09-28T11:00:00-07:00' } }),
    );
    expect(p.timestamp).toBe(Date.parse('2026-09-28T17:00:00Z'));
  });

  it('fails delivery for an impossible all-day date', () => {
    expect(() => mapped(event({ start: { date: '2026-02-30' }, end: { date: '2026-03-01' } }))).toThrow(
      GoogleCalendarError,
    );
  });

  it('ends an event with no end time when it starts', () => {
    const p = mapped(event({ endTimeUnspecified: true, end: undefined }));
    expect(p.end.instant).toBe(p.start.instant);
  });

  it('fails delivery for a start that does not parse', () => {
    expect(() => mapped(event({ start: { dateTime: 'soon' } }))).toThrow(GoogleCalendarError);
    expect(() => mapped(event({ start: { date: '19/09/2026' }, end: { date: '2026-09-20' } }))).toThrow(
      GoogleCalendarError,
    );
  });

  it('keeps a series occurrence with its original start and series snapshot', () => {
    const series = { state: 'fetched' as const, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=FR'], updatedAt: 5 };
    const p = mapped(
      event({
        id: 'series_20260925T130000Z',
        recurringEventId: 'series',
        originalStartTime: { dateTime: '2026-09-25T09:00:00-04:00' },
      }),
      ctx({ series }),
    );
    expect(p.seriesId).toBe('series');
    expect(p.originalStart).toBe('2026-09-25T09:00:00-04:00');
    expect(p.series).toEqual(series);
    const unavailable = mapped(event({ recurringEventId: 'series' }), ctx({ series: { state: 'unavailable' } }));
    expect(unavailable.series).toEqual({ state: 'unavailable' });
    expect(() => mapGoogleCalendarEvent(event({ recurringEventId: 'series' }), ctx())).toThrow(GoogleCalendarError);
  });

  it('keeps roles, rooms, optional and declined attendees with comments, and the user', () => {
    const p = mapped(
      event({
        organizer: { email: 'team@group.calendar.google.com', displayName: 'Team' },
        creator: { email: 'Boss@Acme.test', displayName: 'Boss' },
        attendees: [
          { email: 'Room-1@resource.calendar.google.com', resource: true, responseStatus: 'accepted' },
          { email: 'ana@gmail.com', optional: true, responseStatus: 'declined', comment: 'Away', additionalGuests: 1 },
          { email: ME, self: true, responseStatus: 'accepted' },
          { displayName: 'No email' },
        ],
      }),
    );
    expect(p.participants.map((x) => [x.role, x.value, x.self, x.resource, x.optional, x.responseStatus])).toEqual([
      ['organizer', 'team@group.calendar.google.com', false, false, false, null],
      ['creator', 'boss@acme.test', false, false, false, null],
      ['attendee', 'room-1@resource.calendar.google.com', false, true, false, 'accepted'],
      ['attendee', 'ana@gmail.com', false, false, true, 'declined'],
      ['attendee', ME, true, false, false, 'accepted'],
    ]);
    expect(p.participants[1]!.email).toBe('Boss@Acme.test');
    expect(p.participants[3]).toMatchObject({ comment: 'Away', additionalGuests: 1 });
    // The room and the group calendar are not counterparts: only ana, a consumer address.
    expect(p.context).toBe('personal');
  });

  it('classifies context from counterparts: personal, work, mixed and nobody but the user', () => {
    const withAttendees = (emails: string[]) =>
      mapped(event({ attendees: [{ email: ME, self: true }, ...emails.map((email) => ({ email }))] })).context;
    expect(withAttendees(['ana@gmail.com', 'bob@icloud.com'])).toBe('personal');
    expect(withAttendees(['cy@acme.test'])).toBe('work');
    expect(withAttendees(['ana@gmail.com', 'cy@acme.test'])).toBe('ambiguous');
    expect(withAttendees([])).toBe('ambiguous');
  });

  it("leaves the user's other Google accounts out of the counterparts (add-multiple-google-accounts)", () => {
    const own = ctx({ ownAddresses: [ME, 'me@work.test'] });
    const withAttendees = (emails: string[]) =>
      mapped(event({ attendees: [{ email: ME, self: true }, ...emails.map((email) => ({ email }))] }), own).context;
    expect(withAttendees(['me@work.test'])).toBe('ambiguous');
    expect(withAttendees(['me@work.test', 'ana@gmail.com'])).toBe('personal');
    expect(withAttendees(['colleague@work.test'])).toBe('work');
  });

  it('stores descriptions raw with their detected format and a truthful body state', () => {
    const html = '<p>Agenda</p><script>alert(1)</script><img src="https://t.test/p.gif" width="1" height="1">';
    expect(mapped(event({ description: html }))).toMatchObject({ body: html, bodyFormat: 'html', bodyStatus: 'ok' });
    expect(mapped(event({ description: 'Bring notes\nand coffee' }))).toMatchObject({
      bodyFormat: 'text',
      bodyStatus: 'ok',
    });
    expect(mapped(event({ description: undefined }))).toMatchObject({ body: '', bodyStatus: 'source-empty' });
    expect(mapped(event({ description: '   ' })).bodyStatus).toBe('source-empty');
  });

  it('records an omitted attendee list, conference and attachment links, and skips working-location entries', () => {
    const p = mapped(
      event({
        attendeesOmitted: true,
        location: 'Room 4',
        conferenceData: {
          entryPoints: [
            { entryPointType: 'phone', uri: 'tel:+1' },
            { entryPointType: 'video', uri: 'https://meet.google.com/abc' },
          ],
          conferenceSolution: { name: 'Google Meet' },
        },
        attachments: [
          { fileUrl: 'https://drive.google.com/file/d/1', title: 'Doc', mimeType: 'application/pdf', fileId: '1' },
          { title: 'no url' },
        ],
      }),
    );
    expect(p).toMatchObject({
      attendeesOmitted: true,
      location: 'Room 4',
      conference: { name: 'Google Meet', uri: 'https://meet.google.com/abc' },
    });
    expect(p.attachments).toEqual([
      { title: 'Doc', url: 'https://drive.google.com/file/d/1', mimeType: 'application/pdf', fileId: '1' },
    ]);
    expect(mapped(event({ hangoutLink: 'https://meet.google.com/x' })).conference).toEqual({
      name: null,
      uri: 'https://meet.google.com/x',
    });
    expect(mapGoogleCalendarEvent(event({ eventType: 'workingLocation' }), ctx())).toBeNull();
    expect(mapped(event({ eventType: 'birthday' })).eventType).toBe('birthday');
    expect(mapped(event({ htmlLink: 'http://insecure.test' })).deepLink).toBeUndefined();
  });

  it('never maps a cancelled entry directly', () => {
    expect(() => mapGoogleCalendarEvent(validateEvent({ id: 'x', status: 'cancelled' }), ctx())).toThrow(
      GoogleCalendarError,
    );
  });
});

describe('cancelledPayload', () => {
  it('keeps stored details, marks the occurrence and keeps the first learned time on repeat', () => {
    const stored = mapped(event());
    const report = validateEvent({ id: 'evt1', status: 'cancelled', etag: '"2"', updated: '2026-09-03T00:00:00Z' });
    const first = cancelledPayload(stored, report, 1000);
    validatePayload(first, 'google-calendar');
    expect(first).toMatchObject({
      status: 'cancelled',
      cancelledAt: 1000,
      title: 'Planning',
      providerRevision: '"2"',
      updatedAt: Date.UTC(2026, 8, 3),
    });
    expect(first.participants).toEqual(stored.participants);
    expect(cancelledPayload(first, report, 2000)).toEqual(first);
  });
});
