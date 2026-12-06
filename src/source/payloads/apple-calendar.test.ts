import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { allDayKey } from '../../shared/web/allDayDate';
import { validateAppleCalendarPayload } from './apple-calendar';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture as an edited occurrence of a recurring event with a room. */
const full = variant(fixturePayload('e1', 'apple-calendar'), (d) => {
  d.eventIdentifier = 'E1:occ';
  d.detached = true;
  d.seriesId = 'series-1';
  d.originalStart = '2026-09-01T09:00:00Z';
  d.series = { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: 50 };
  d.location = 'Room 1';
  d.structuredLocation = 'Room 1, Floor 2';
  d.participants.push({
    role: 'attendee',
    address: 'urn:apple:resource:room-1',
    value: 'urn:apple:resource:room-1',
    name: 'Room 1',
    self: false,
    resource: true,
    participantStatus: 'accepted',
    participantRole: 'non-participant',
    participantType: 'room',
  });
});
/** An all-day occurrence: dates, exclusive end, timestamp the start date's key. */
const allDay: Edit = (d) => {
  d.allDay = true;
  d.start = { instant: null, date: '2026-09-01', timeZone: null };
  d.end = { instant: null, date: '2026-09-02', timeZone: null };
  d.timestamp = allDayKey('2026-09-01');
};
const check = (edit: Edit): string | null => refusal(() => validateAppleCalendarPayload(variant(full, edit)));

describe('validateAppleCalendarPayload', () => {
  it('accepts the acceptance fixture and a recurring occurrence with a room', () => {
    expect(refusal(() => validateAppleCalendarPayload(variant(fixturePayload('e1', 'apple-calendar'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it('accepts an all-day, a floating, a canceled and a series-unavailable occurrence', () => {
    expect(check(allDay)).toBeNull();
    const floating: Edit = (d) => {
      d.floating = true;
      d.start.timeZone = null;
      d.end.timeZone = null;
    };
    expect(check(floating)).toBeNull();
    expect(check((d) => ((d.status = 'canceled'), (d.cancelledAt = 400)))).toBeNull();
    expect(check((d) => (d.series = { state: 'unavailable' }))).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['an occurrence without an account', (d) => (d.accountKey = ''), 'empty-key'],
    ['an occurrence without an external id', (d) => (d.externalId = null), 'invalid-text'],
    ['an occurrence without an occurrence key', (d) => (d.occurrenceKey = ''), 'empty-key'],
    ['an event identifier that is not text', (d) => (d.eventIdentifier = 1), 'invalid-text'],
    ['an occurrence without a calendar id', (d) => delete d.calendarId, 'invalid-text'],
    ['a calendar that is not an object', (d) => (d.calendar = 'Calendar'), 'invalid-object'],
    ['a calendar title that is not text', (d) => (d.calendar.title = null), 'invalid-text'],
    ['a calendar of an unknown kind', (d) => (d.calendar.kind = 'google'), 'invalid-calendar'],
    ['a calendar that does not say whether it is read-only', (d) => (d.calendar.immutable = 0), 'invalid-calendar'],
    ['a calendar that does not say whether it is subscribed', (d) => delete d.calendar.subscribed, 'invalid-calendar'],
    ['an unknown status (spelt the Google way)', (d) => (d.status = 'cancelled'), 'invalid-event-status'],
    ['a cancellation date that is not an integer', (d) => (d.cancelledAt = 'now'), 'invalid-date'],
    ['a cancellation date on a confirmed occurrence', (d) => (d.cancelledAt = 400), 'invalid-cancelled-at'],
    ['a canceled occurrence without a date', (d) => (d.status = 'canceled'), 'invalid-cancelled-at'],
    ['an occurrence without availability', (d) => (d.availability = ''), 'empty-key'],
    ['a detached flag that is not a boolean', (d) => (d.detached = null), 'invalid-event'],
    ['a series id that is not text', (d) => (d.seriesId = 1), 'invalid-text'],
    ['an original start that is not text', (d) => (d.originalStart = 100), 'invalid-text'],
    ['a series without its rules', (d) => (d.series = null), 'invalid-series'],
    ['rules without a series', (d) => (d.seriesId = null), 'invalid-series'],
    ['a series that is not an object', (d) => (d.series = 'weekly'), 'invalid-object'],
    ['rules that are not a list', (d) => (d.series.recurrence = 'RRULE:FREQ=WEEKLY'), 'invalid-list'],
    ['a rule that is not text', (d) => (d.series.recurrence = [1]), 'invalid-text'],
    ['a series update that is not an integer', (d) => (d.series.updatedAt = 'today'), 'invalid-date'],
    ['a series in an unknown state', (d) => (d.series = { state: 'pending' }), 'invalid-series'],
    ['an all-day flag that is not a boolean', (d) => (d.allDay = 'no'), 'invalid-event'],
    ['a floating flag that is missing', (d) => delete d.floating, 'invalid-event'],
    ['an all-day occurrence that floats', (d) => (allDay(d), (d.floating = true)), 'invalid-event-time'],
    ['a start that is not an object', (d) => (d.start = 100), 'invalid-object'],
    ['a zone that is not text', (d) => (d.start.timeZone = 0), 'invalid-text'],
    ['an all-day start with an instant', (d) => (allDay(d), (d.start.instant = 100)), 'invalid-event-time'],
    ['an all-day end that is not a day', (d) => (allDay(d), (d.end.date = '2026-09-02T00:00')), 'invalid-event-time'],
    ['a timed start with a date', (d) => (d.start.date = '2026-09-01'), 'invalid-event-time'],
    ['a timed start without an instant', (d) => (d.end.instant = null), 'invalid-date'],
    ['a zoned occurrence without a zone', (d) => (d.end.timeZone = null), 'invalid-event-time'],
    ['a floating occurrence with a zone', (d) => (d.floating = true), 'invalid-event-time'],
    ['an end before the start', (d) => (d.end.instant = 50), 'invalid-event-time'],
    ['an all-day end before the start', (d) => (allDay(d), (d.end.date = '2026-08-31')), 'invalid-event-time'],
    ['an occurrence without a timestamp', (d) => (d.timestamp = null), 'invalid-event-time'],
    ['an all-day timestamp of another day', (d) => (allDay(d), (d.timestamp = 0)), 'invalid-event-time'],
    // Value: protects=an impossible all-day date is refused as invalid-event-time, never a thrown RangeError
    // (allDayKeyOrNull); fails_when=the check calls allDayKey directly or accepts the rolled-over key;
    // why_new=only Google Calendar's impossible date was tested (contract.test.ts); seam=none
    [
      'an impossible all-day date with its rolled-over key',
      (d) => (
        allDay(d),
        (d.start.date = '2026-02-30'),
        (d.end.date = '2026-03-02'),
        (d.timestamp = Date.UTC(2026, 2, 2))
      ),
      'invalid-event-time',
    ],
    ['a location that is not text', (d) => (d.location = {}), 'invalid-text'],
    ['a structured location that is not text', (d) => (d.structuredLocation = 1), 'invalid-text'],
    ['a creation date that is not an integer', (d) => (d.createdAt = 1.5), 'invalid-date'],
    ['a modification date given as text', (d) => (d.modifiedAt = '100'), 'invalid-date'],
    ['participants that are not a list', (d) => (d.participants = null), 'invalid-list'],
    ['a participant that is not an object', (d) => (d.participants = ['mailto:a@example.test']), 'invalid-object'],
    ['a participant in an unknown role', (d) => (d.participants[0].role = 'creator'), 'invalid-role'],
    ['a participant without an address', (d) => (d.participants[0].address = ''), 'empty-key'],
    ['a participant without an identifier', (d) => delete d.participants[1].value, 'invalid-text'],
    ['a participant name that is not text', (d) => (d.participants[0].name = 1), 'invalid-text'],
    [
      'a participant that does not say whether it is the user',
      (d) => (d.participants[0].self = null),
      'invalid-participant',
    ],
    [
      'a participant that does not say whether it is a room',
      (d) => delete d.participants[1].resource,
      'invalid-participant',
    ],
    ['a participant without a status', (d) => (d.participants[0].participantStatus = ''), 'empty-key'],
    ['a participant type given as a raw integer', (d) => (d.participants[1].participantType = 2), 'invalid-text'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
