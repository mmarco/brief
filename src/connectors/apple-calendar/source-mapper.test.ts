/**
 * The EventKit → payload mapping: times and zones, identity, parties, notes
 * and context. Every case here is a fact the spec names, checked against the
 * payload validator so a mapping that would be refused at ingestion fails
 * here instead.
 */
import { describe, expect, it } from 'vitest';
import { mapRawSourceEvent, mapParticipant, calendarKind } from './source-mapper';
import { appleCalendarNativeKey, validatePayload } from '../../source/contract';
import { allDayKey } from '../../shared/web/allDayDate';
import { occurrenceKey } from './occurrence';
import type { RawEvent, RawParticipant } from './native/index';

const ACCOUNT = 'calendar-account:ICLOUD-1';
const LEARNED = 1_700_000_000_000;

function person(over: Partial<RawParticipant> = {}): RawParticipant {
  return {
    name: 'Anna Lopez',
    url: 'mailto:Anna@Example.com',
    status: 2,
    role: 1,
    type: 1,
    isCurrentUser: false,
    ...over,
  };
}
function event(over: Partial<RawEvent> = {}): RawEvent {
  return {
    externalId: 'ext-1',
    eventIdentifier: 'evt-1',
    title: 'Quarterly review',
    location: '',
    structuredLocationTitle: '',
    notes: '',
    url: '',
    timeZone: 'America/New_York',
    startMs: Date.UTC(2026, 4, 12, 15, 0, 0),
    endMs: Date.UTC(2026, 4, 12, 16, 0, 0),
    allDay: false,
    startDay: '',
    endDay: '',
    isDetached: false,
    hasRecurrenceRules: false,
    status: 1,
    availability: 0,
    calendarTitle: 'Work',
    calendarIdentifier: 'cal-1',
    calendarType: 1,
    calendarSubscribed: false,
    calendarImmutable: false,
    sourceTitle: 'iCloud',
    sourceIdentifier: 'ICLOUD-1',
    sourceType: 2,
    attendees: [],
    organizer: null,
    creationMs: 0,
    lastModifiedMs: 0,
    occurrenceStartMs: 0,
    recurrenceRules: [],
    ...over,
  };
}
const map = (raw: RawEvent, over: Partial<Parameters<typeof mapRawSourceEvent>[1]> = {}) =>
  mapRawSourceEvent(raw, { accountKey: ACCOUNT, workDomains: ['acme.test'], learnedAt: LEARNED, ...over });
const valid = (payload: unknown): void => expect(() => validatePayload(payload, 'apple-calendar')).not.toThrow();

describe('Apple Calendar source mapper', () => {
  it('maps a timed occurrence with its zone, and produces a valid payload', () => {
    const payload = map(event())!;
    valid(payload);
    expect(payload).toMatchObject({
      accountKey: ACCOUNT,
      externalId: 'ext-1',
      occurrenceKey: String(Date.UTC(2026, 4, 12, 15, 0, 0)),
      calendarId: 'cal-1',
      allDay: false,
      floating: false,
      status: 'confirmed',
      availability: 'busy',
      timestamp: Date.UTC(2026, 4, 12, 15, 0, 0),
      start: { instant: Date.UTC(2026, 4, 12, 15, 0, 0), date: null, timeZone: 'America/New_York' },
      calendar: { title: 'Work', kind: 'caldav', immutable: false, subscribed: false },
    });
    expect(payload.nativeKey).toBe(appleCalendarNativeKey('ext-1', payload.occurrenceKey));
  });

  it("keeps a floating event zoneless instead of giving it the Mac's zone", () => {
    const payload = map(event({ timeZone: '' }))!;
    valid(payload);
    expect(payload.floating).toBe(true);
    expect(payload.start.timeZone).toBeNull();
    // A floating occurrence is keyed on its local wall clock, not its instant,
    // so a trip does not duplicate it.
    expect(payload.occurrenceKey).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it("stores an all-day span as the binding's dates, which do not shift with the Mac's zone", () => {
    const payload = map(
      event({
        allDay: true,
        timeZone: 'America/New_York',
        startDay: '2026-03-01',
        endDay: '2026-03-04',
        startMs: Date.UTC(2026, 2, 1, 5, 0, 0),
        endMs: Date.UTC(2026, 2, 4, 4, 59, 59),
      }),
    )!;
    valid(payload);
    expect(payload.start).toEqual({ instant: null, date: '2026-03-01', timeZone: 'America/New_York' });
    expect(payload.end).toEqual({ instant: null, date: '2026-03-04', timeZone: 'America/New_York' });
    expect(payload.occurrenceKey).toBe('2026-03-01');
    // The ordering key is the all-day date key of the start date, whatever the zone.
    expect(payload.timestamp).toBe(allDayKey('2026-03-01'));
  });

  it('gives a one-day all-day event ending at 23:59:59 its exclusive end date', () => {
    // EventKit's own shape: no zone, midnight to the last moment of the day.
    const startMs = new Date(2026, 9, 3).getTime(),
      endMs = new Date(2026, 9, 3, 23, 59, 59).getTime();
    const payload = map(
      event({ allDay: true, timeZone: '', startDay: '2026-10-03', endDay: '2026-10-04', startMs, endMs }),
    )!;
    valid(payload);
    expect(payload.start.date).toBe('2026-10-03');
    expect(payload.end.date).toBe('2026-10-04');
    expect(payload.timestamp).toBe(allDayKey('2026-10-03'));
    const threeDays = map(
      event({
        allDay: true,
        timeZone: '',
        startDay: '2026-10-03',
        endDay: '2026-10-06',
        startMs,
        endMs: new Date(2026, 9, 5, 23, 59, 59).getTime(),
      }),
    )!;
    expect([threeDays.start.date, threeDays.end.date]).toEqual(['2026-10-03', '2026-10-06']);
  });

  it('keys an all-day occurrence exactly as before the binding reported its day', () => {
    // The previous rule derived the date from the start instant in the Mac's zone;
    // the binding's day is that same date, so no occurrence is re-keyed.
    const raw = event({
      allDay: true,
      timeZone: '',
      startDay: '2026-10-03',
      endDay: '2026-10-04',
      startMs: new Date(2026, 9, 3).getTime(),
      endMs: new Date(2026, 9, 3, 23, 59, 59).getTime(),
    });
    expect(occurrenceKey(raw)).toBe(occurrenceKey({ ...raw, startDay: '' }));
    expect(map(raw)!.occurrenceKey).toBe('2026-10-03');
  });

  it('refuses an all-day event the binding gave no dates for', () => {
    const base = {
      allDay: true,
      timeZone: '',
      startMs: new Date(2026, 9, 3).getTime(),
      endMs: new Date(2026, 9, 3, 23, 59, 59).getTime(),
    };
    expect(map(event({ ...base, startDay: '', endDay: '' }))).toBeNull();
    expect(map(event({ ...base, startDay: '2026-10-03', endDay: '2026-10-03' }))).toBeNull();
    expect(map(event({ ...base, startDay: '03/10/2026', endDay: '2026-10-04' }))).toBeNull();
  });

  it('refuses an occurrence it cannot store truthfully', () => {
    expect(map(event({ startMs: 0 }))).toBeNull();
    expect(map(event({ externalId: '' }))).toBeNull();
    expect(map(event({ calendarIdentifier: '' }))).toBeNull();
    // A calendar whose account EventKit did not report cannot be attributed.
    expect(map(event({ sourceIdentifier: '' }))).toBeNull();
  });

  it("carries the series, its rules and the occurrence's original start", () => {
    const payload = map(
      event({
        hasRecurrenceRules: true,
        isDetached: true,
        lastModifiedMs: 5_000,
        occurrenceStartMs: Date.UTC(2026, 4, 5, 15, 0, 0),
        recurrenceRules: [
          {
            frequency: 1,
            interval: 1,
            firstDayOfTheWeek: 0,
            daysOfTheWeek: [{ dayOfTheWeek: 3, weekNumber: 0 }],
            daysOfTheMonth: [],
            daysOfTheYear: [],
            weeksOfTheYear: [],
            monthsOfTheYear: [],
            setPositions: [],
            endCount: null,
            endDateMs: null,
          },
        ],
      }),
    )!;
    valid(payload);
    expect(payload.seriesId).toBe('ext-1');
    expect(payload.series).toEqual({ state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TU'], updatedAt: 5_000 });
    expect(payload.detached).toBe(true);
    expect(payload.originalStart).toBe(String(Date.UTC(2026, 4, 5, 15, 0, 0)));

    // A rule EventKit reports in a shape we cannot express is unavailable, not invented.
    const opaque = map(
      event({
        hasRecurrenceRules: true,
        recurrenceRules: [
          {
            frequency: 9,
            interval: 1,
            firstDayOfTheWeek: 0,
            daysOfTheWeek: [],
            daysOfTheMonth: [],
            daysOfTheYear: [],
            weeksOfTheYear: [],
            monthsOfTheYear: [],
            setPositions: [],
            endCount: null,
            endDateMs: null,
          },
        ],
      }),
    )!;
    expect(opaque.series).toEqual({ state: 'unavailable' });
    expect(opaque.seriesId).toBe('ext-1');
    // A non-recurring occurrence carries neither.
    expect(map(event())!.series).toBeNull();
    expect(map(event())!.seriesId).toBeNull();
  });

  it('stores the same attendees identically whatever order EventKit returns them in', () => {
    // Real EventKit reordered a series' three attendees after a relaunch, and
    // the payload fingerprint turned that into a revision.
    const people = [
      person({ name: 'Cara', url: 'mailto:cara@acme.test' }),
      person({ name: 'Me', url: 'mailto:me@acme.test', isCurrentUser: true }),
      person({ name: 'Al', url: 'mailto:al@acme.test', status: 2 }),
    ];
    const organizer = person({ name: 'Anna', url: 'mailto:anna@acme.test' });
    const first = map(event({ organizer, attendees: people }))!;
    const reordered = map(event({ organizer, attendees: [people[2]!, people[0]!, people[1]!] }))!;
    expect(reordered).toEqual(first);
    expect(first.participants.map((p) => p.value)).toEqual([
      'anna@acme.test',
      'al@acme.test',
      'cara@acme.test',
      'me@acme.test',
    ]);
  });

  it('stores parties in their roles, marking the user and the rooms', () => {
    const payload = map(
      event({
        organizer: person({ name: 'Anna Lopez', url: 'mailto:Anna@Example.com', role: 3 }),
        attendees: [
          person({ name: 'Me', url: 'mailto:me@acme.test', isCurrentUser: true }),
          person({ name: 'Room 4', url: 'urn:apple:resource:room-4', type: 2 }),
          person({ name: 'Bob', url: 'mailto:bob@acme.test', status: 3, role: 2 }),
        ],
      }),
    )!;
    valid(payload);
    expect(payload.participants.map((p) => [p.role, p.value, p.self, p.resource])).toEqual([
      ['organizer', 'anna@example.com', false, false],
      ['attendee', 'bob@acme.test', false, false],
      ['attendee', 'me@acme.test', true, false],
      ['attendee', 'urn:apple:resource:room-4', false, true],
    ]);
    expect(payload.participants[0]).toMatchObject({
      participantRole: 'chair',
      participantStatus: 'accepted',
      participantType: 'person',
    });
    expect(payload.participants[1]).toMatchObject({ participantStatus: 'declined', participantRole: 'optional' });
    // A party with no URL at all cannot be stored as an identity.
    expect(mapParticipant(person({ url: '' }), 'attendee')).toBeNull();
  });

  it('classifies context from the counterparts, never from rooms or the user', () => {
    const attendee = (email: string, over: Partial<RawParticipant> = {}) => person({ url: `mailto:${email}`, ...over });
    const context = (attendees: RawParticipant[], selfEmail?: string): string =>
      map(event({ attendees }), selfEmail === undefined ? {} : { selfEmail })!.context;

    expect(context([attendee('friend@gmail.com')])).toBe('personal');
    expect(context([attendee('bob@acme.test')])).toBe('work');
    expect(context([attendee('friend@gmail.com'), attendee('bob@acme.test')])).toBe('ambiguous');
    // Only the user, or only rooms: nobody to classify.
    expect(context([attendee('me@acme.test', { isCurrentUser: true })])).toBe('ambiguous');
    expect(context([person({ url: 'urn:apple:resource:room-4', type: 2 })])).toBe('ambiguous');
    // The user's own address is not a counterpart even when EventKit did not flag it.
    expect(context([attendee('me@acme.test'), attendee('friend@gmail.com')], 'me@acme.test')).toBe('personal');
  });

  it('stores notes as they came, with the detected format and a truthful state', () => {
    const plain = map(event({ notes: 'Bring the hiring plan.' }))!;
    expect(plain).toMatchObject({ body: 'Bring the hiring plan.', bodyFormat: 'text', bodyStatus: 'ok' });
    const html = map(event({ notes: '<div>Agenda</div><p>Roadmap<script>steal()</script></p>' }))!;
    expect(html).toMatchObject({ bodyFormat: 'html', bodyStatus: 'ok' });
    // The mapper stores the raw notes; sanitizing is the shared normalization boundary.
    expect(html.body).toContain('<script>');
    const empty = map(event({ notes: '   ' }))!;
    expect(empty).toMatchObject({ bodyStatus: 'source-empty' });
    valid(empty);
  });

  it("keeps the first cancellation time and names EventKit's calendar kinds", () => {
    const cancelled = map(event({ status: 3 }))!;
    expect(cancelled).toMatchObject({ status: 'canceled', cancelledAt: LEARNED });
    valid(cancelled);
    // A cancellation Brief already learned keeps its original time.
    expect(map(event({ status: 3 }), { stored: { cancelledAt: 42 } })!.cancelledAt).toBe(42);
    expect(map(event())!.cancelledAt).toBeNull();

    expect([0, 1, 2, 3, 4, 9].map(calendarKind)).toEqual([
      'local',
      'caldav',
      'exchange',
      'subscription',
      'birthday',
      'unknown',
    ]);
  });

  it('stores whole milliseconds, whatever precision NSDate carried', () => {
    // A real calendar returned 1758326400000.0001: the payload validator
    // refuses a fractional instant, so nothing downstream may see one.
    const payload = map(
      event({
        startMs: 1_758_326_400_000.0001,
        endMs: 1_758_330_000_000.9,
        creationMs: 1_700_000_000_000.4,
        lastModifiedMs: 1_700_000_000_500.6,
        occurrenceStartMs: 1_757_721_600_000.2,
      }),
    )!;
    valid(payload);
    expect(payload.start.instant).toBe(1_758_326_400_000);
    expect(payload.end.instant).toBe(1_758_330_000_001);
    expect(payload.timestamp).toBe(1_758_326_400_000);
    expect(payload.createdAt).toBe(1_700_000_000_000);
    expect(payload.modifiedAt).toBe(1_700_000_000_501);
    expect(payload.originalStart).toBe('1757721600000');
    expect(payload.occurrenceKey).toBe('1758326400000');
  });

  it("treats EventKit's missing dates as absent, not as 1970", () => {
    const payload = map(event({ creationMs: 0, lastModifiedMs: 0, occurrenceStartMs: 0 }))!;
    expect(payload).toMatchObject({ createdAt: null, modifiedAt: null, originalStart: null });
    valid(payload);
  });
});
