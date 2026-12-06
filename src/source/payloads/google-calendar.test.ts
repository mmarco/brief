import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { allDayKey } from '../../shared/web/allDayDate';
import { validateGoogleCalendarPayload } from './google-calendar';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture as a recurring meeting with a call, a room, a guest and a Drive file. */
const full = variant(fixturePayload('ev1', 'google-calendar'), (d) => {
  d.icalUid = 'ev1@google.com';
  d.seriesId = 'series-1';
  d.originalStart = '2026-09-01T09:00:00Z';
  d.series = { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: null };
  d.location = 'Room 1';
  d.conference = { name: 'Google Meet', uri: 'https://meet.google.com/abc-defg-hij' };
  d.transparency = 'opaque';
  d.visibility = 'private';
  d.participants.push(
    {
      role: 'attendee',
      email: 'Room-1@Resource.Calendar.Google.Com',
      value: 'room-1@resource.calendar.google.com',
      name: 'Room 1',
      self: false,
      resource: true,
      optional: false,
      responseStatus: 'accepted',
      comment: null,
      additionalGuests: null,
    },
    {
      role: 'attendee',
      email: 'b@example.test',
      value: 'b@example.test',
      name: 'B',
      self: true,
      resource: false,
      optional: true,
      responseStatus: 'tentative',
      comment: 'Late',
      additionalGuests: 1,
    },
  );
  d.attachments = [
    { title: 'Agenda', url: 'https://drive.google.com/file/d/f1', mimeType: 'application/pdf', fileId: 'f1' },
  ];
});
/** An all-day occurrence: dates, exclusive end, timestamp the start date's key. */
const allDay: Edit = (d) => {
  d.allDay = true;
  d.start = { instant: null, date: '2026-09-01', timeZone: null };
  d.end = { instant: null, date: '2026-09-02', timeZone: null };
  d.timestamp = allDayKey('2026-09-01');
};
const check = (edit: Edit): string | null => refusal(() => validateGoogleCalendarPayload(variant(full, edit)));
const guest =
  (field: string, to: unknown): Edit =>
  (d) =>
    (d.participants[2][field] = to);

describe('validateGoogleCalendarPayload', () => {
  it('accepts the acceptance fixture and a recurring meeting with a call, guests and a file', () => {
    expect(refusal(() => validateGoogleCalendarPayload(variant(fixturePayload('ev1', 'google-calendar'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it('accepts an all-day, a cancelled and a series-unavailable occurrence', () => {
    expect(check(allDay)).toBeNull();
    expect(check((d) => ((d.status = 'cancelled'), (d.cancelledAt = 400)))).toBeNull();
    expect(check((d) => (d.series = { state: 'unavailable' }))).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['an occurrence without a calendar id', (d) => (d.calendarId = ''), 'empty-key'],
    ['an occurrence without an event id', (d) => (d.eventId = null), 'invalid-text'],
    ['an occurrence without a start', (d) => (d.timestamp = null), 'google-calendar-missing-start'],
    ['a calendar that is not an object', (d) => (d.calendar = null), 'invalid-object'],
    ['a calendar summary that is not text', (d) => (d.calendar.summary = 1), 'invalid-text'],
    ['a calendar zone that is not text', (d) => (d.calendar.timeZone = 0), 'invalid-text'],
    ['a calendar without an access role', (d) => (d.calendar.accessRole = ''), 'empty-key'],
    ['a calendar that does not say whether it is primary', (d) => (d.calendar.primary = 'yes'), 'invalid-calendar'],
    ['an iCal UID that is not text', (d) => (d.icalUid = 5), 'invalid-text'],
    ['an unknown status (spelt the Apple way)', (d) => (d.status = 'canceled'), 'invalid-event-status'],
    ['a cancellation date that is not an integer', (d) => (d.cancelledAt = 1.5), 'invalid-date'],
    ['a cancellation date on a confirmed occurrence', (d) => (d.cancelledAt = 400), 'invalid-cancelled-at'],
    ['a cancelled occurrence without a date', (d) => (d.status = 'cancelled'), 'invalid-cancelled-at'],
    ['an occurrence without an event type', (d) => (d.eventType = ''), 'empty-key'],
    ['a series id that is not text', (d) => (d.seriesId = 1), 'invalid-text'],
    ['an original start that is not text', (d) => (d.originalStart = 100), 'invalid-text'],
    ['a series without its rules', (d) => (d.series = null), 'invalid-series'],
    ['a series that is not an object', (d) => (d.series = []), 'invalid-object'],
    ['rules that are not a list', (d) => (d.series.recurrence = null), 'invalid-list'],
    ['a rule that is not text', (d) => (d.series.recurrence = [{}]), 'invalid-text'],
    ['a series update that is not an integer', (d) => (d.series.updatedAt = '2026'), 'invalid-date'],
    ['a series in an unknown state', (d) => (d.series.state = 'stale'), 'invalid-series'],
    ['an all-day flag that is not a boolean', (d) => delete d.allDay, 'invalid-event'],
    ['a start that is not an object', (d) => (d.start = '2026-09-01'), 'invalid-object'],
    ['a zone that is not text', (d) => (d.end.timeZone = 1), 'invalid-text'],
    ['an all-day start with an instant', (d) => (allDay(d), (d.start.instant = 0)), 'invalid-event-time'],
    ['an all-day end that is not a day', (d) => (allDay(d), (d.end.date = null)), 'invalid-event-time'],
    ['a timed end with a date', (d) => (d.end.date = '2026-09-01'), 'invalid-event-time'],
    ['a timed start without an instant', (d) => (d.start.instant = '100'), 'invalid-date'],
    ['an end before the start', (d) => (d.end.instant = 99), 'invalid-event-time'],
    ['an all-day end before the start', (d) => (allDay(d), (d.end.date = '2026-08-01')), 'invalid-event-time'],
    [
      'an all-day timestamp at a zone’s midnight',
      (d) => (allDay(d), (d.timestamp -= 7 * 3600_000)),
      'invalid-event-time',
    ],
    ['a location that is not text', (d) => (d.location = 1), 'invalid-text'],
    ['a call that is not an object', (d) => (d.conference = 'https://meet.google.com/x'), 'invalid-object'],
    ['a call name that is not text', (d) => (d.conference.name = 1), 'invalid-text'],
    ['a call without an address', (d) => (d.conference.uri = ''), 'empty-key'],
    ['a transparency that is not text', (d) => (d.transparency = true), 'invalid-text'],
    ['a visibility that is not text', (d) => (d.visibility = 0), 'invalid-text'],
    ['a guest-list flag that is not a boolean', (d) => (d.attendeesOmitted = 'no'), 'invalid-event'],
    ['a creation date that is not an integer', (d) => (d.createdAt = 'x'), 'invalid-date'],
    ['an update date that is not an integer', (d) => (d.updatedAt = 2.5), 'invalid-date'],
    ['participants that are not a list', (d) => (d.participants = {}), 'invalid-list'],
    ['a participant that is not an object', (d) => (d.participants = ['a@example.test']), 'invalid-object'],
    ['a participant in an unknown role', (d) => (d.participants[0].role = 'sender'), 'invalid-role'],
    ['a participant without an email', guest('email', ''), 'empty-key'],
    ['a participant without an identifier', guest('value', null), 'invalid-text'],
    ['an identifier that is not the lowercased email', guest('value', 'B@example.test'), 'invalid-identifier'],
    ['a participant name that is not text', guest('name', 1), 'invalid-text'],
    ['a participant that does not say whether it is the user', guest('self', null), 'invalid-participant'],
    ['a participant that does not say whether it is optional', guest('optional', 'no'), 'invalid-participant'],
    ['a response that is not text', guest('responseStatus', 1), 'invalid-text'],
    ['a comment that is not text', guest('comment', []), 'invalid-text'],
    ['a negative number of extra guests', guest('additionalGuests', -1), 'invalid-participant'],
    ['extra guests given as text', guest('additionalGuests', '1'), 'invalid-participant'],
    ['attachments that are not a list', (d) => (d.attachments = null), 'invalid-list'],
    ['an attachment that is not an object', (d) => (d.attachments = ['f1']), 'invalid-object'],
    ['an attachment title that is not text', (d) => (d.attachments[0].title = null), 'invalid-text'],
    ['an attachment without an address', (d) => (d.attachments[0].url = ''), 'empty-key'],
    ['an attachment mime type that is not text', (d) => (d.attachments[0].mimeType = 1), 'invalid-text'],
    ['an attachment file id that is not text', (d) => (d.attachments[0].fileId = 1), 'invalid-text'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
