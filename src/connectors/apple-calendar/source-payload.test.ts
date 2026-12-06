/**
 * The Apple Calendar v1 payload contract: what an occurrence must carry before
 * anything commits. Times, status/cancellation agreement, series pairing and
 * participant roles are all refused at this boundary rather than stored wrong.
 */
import { describe, it, expect } from 'vitest';
import { validatePayload, appleCalendarNativeKey, type SourcePayloads } from '../../source/contract';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { allDayKey } from '../../shared/web/allDayDate';

type Payload = SourcePayloads['apple-calendar'];
const base = (over: Partial<Payload> = {}): Payload => ({
  ...(fixturePayload('a', 'apple-calendar') as Payload),
  ...over,
});
const valid = (p: Payload): void => expect(() => validatePayload(p, 'apple-calendar')).not.toThrow();
const invalid = (p: unknown, code?: string): void => {
  const run = (): void => validatePayload(p, 'apple-calendar');
  code === undefined ? expect(run).toThrow() : expect(run).toThrow(code);
};

describe('apple-calendar payload', () => {
  it('accepts a timed, an all-day and a floating occurrence', () => {
    valid(base());
    valid(
      base({
        allDay: true,
        floating: false,
        start: { instant: null, date: '2026-03-01', timeZone: 'America/New_York' },
        end: { instant: null, date: '2026-03-04', timeZone: 'America/New_York' },
        timestamp: allDayKey('2026-03-01'),
      }),
    );
    valid(
      base({
        floating: true,
        start: { instant: 100, date: null, timeZone: null },
        end: { instant: 200, date: null, timeZone: null },
      }),
    );
  });

  it('refuses an all-day occurrence not ordered by its date key, or on an impossible date', () => {
    const allDay = (date: string, timestamp: number) =>
      base({
        allDay: true,
        floating: false,
        timestamp,
        start: { instant: null, date, timeZone: null },
        end: { instant: null, date: '2026-03-04', timeZone: null },
      });
    valid(allDay('2026-03-01', allDayKey('2026-03-01')));
    // Midnight in a zone (New York's is 05:00Z) is not the key.
    invalid(allDay('2026-03-01', Date.UTC(2026, 2, 1, 5)), 'invalid-event-time');
    invalid(allDay('2026-02-30', Date.UTC(2026, 2, 2)), 'invalid-event-time');
  });

  it('refuses an occurrence with no usable start', () => {
    invalid(base({ timestamp: null }), 'invalid-event-time');
    invalid(base({ start: { instant: null, date: null, timeZone: 'UTC' } }), 'invalid-date');
    invalid(base({ end: { instant: 50, date: null, timeZone: 'UTC' } }), 'invalid-event-time');
    // An all-day event stores dates, never an instant, and vice versa.
    invalid(base({ allDay: true, start: { instant: 100, date: null, timeZone: 'UTC' } }), 'invalid-event-time');
    invalid(base({ start: { instant: 100, date: '2026-03-01', timeZone: 'UTC' } }), 'invalid-event-time');
    // A floating event has no zone; a zoned one must name it.
    invalid(base({ floating: true }), 'invalid-event-time');
    invalid(base({ start: { instant: 100, date: null, timeZone: null } }), 'invalid-event-time');
    invalid(base({ allDay: true, floating: true }), 'invalid-event-time');
  });

  it('keeps status and the learned cancellation time in agreement', () => {
    valid(base({ status: 'canceled', cancelledAt: 1_700_000_000_000 }));
    valid(base({ status: 'tentative', cancelledAt: null }));
    invalid(base({ status: 'canceled' }), 'invalid-cancelled-at');
    invalid(base({ cancelledAt: 1 }), 'invalid-cancelled-at');
    invalid(base({ status: 'cancelled' as unknown as Payload['status'], cancelledAt: null }), 'invalid-event-status');
  });

  it('pairs a series with its rules, or neither', () => {
    valid(
      base({ seriesId: 'ext-1', series: { state: 'fetched', recurrence: ['RRULE:FREQ=WEEKLY'], updatedAt: null } }),
    );
    valid(base({ seriesId: 'ext-1', series: { state: 'unavailable' } }));
    invalid(base({ seriesId: 'ext-1' }), 'invalid-series');
    invalid(base({ series: { state: 'fetched', recurrence: [], updatedAt: null } }), 'invalid-series');
    invalid(
      base({ seriesId: 'ext-1', series: { state: 'guessed' } as unknown as Payload['series'] }),
      'invalid-series',
    );
  });

  it('requires an account, an external id, an occurrence key and a calendar', () => {
    for (const field of ['accountKey', 'externalId', 'occurrenceKey', 'calendarId', 'availability'] as const)
      invalid(base({ [field]: '' } as Partial<Payload>));
    invalid(
      base({
        calendar: {
          title: 'Work',
          kind: 'made-up' as Payload['calendar']['kind'],
          immutable: false,
          subscribed: false,
        },
      }),
      'invalid-calendar',
    );
  });

  it("requires a role and EventKit's named enums on every party", () => {
    const party = base().participants[0]!;
    invalid(base({ participants: [{ ...party, role: 'creator' as unknown as 'attendee' }] }), 'invalid-role');
    invalid(base({ participants: [{ ...party, participantStatus: '' }] }), 'empty-key');
    invalid(base({ participants: [{ ...party, self: 'yes' as unknown as boolean }] }), 'invalid-participant');
    // A room keeps its urn: address and is marked a resource.
    valid(
      base({
        participants: [
          {
            ...party,
            address: 'urn:apple:resource:room-4',
            value: 'urn:apple:resource:room-4',
            resource: true,
            participantType: 'room',
          },
        ],
      }),
    );
  });

  it('keys an occurrence unambiguously whatever the ids contain', () => {
    expect(appleCalendarNativeKey('ext-1', '1000')).toBe('["ext-1","1000"]');
    expect(appleCalendarNativeKey('a:b', 'c')).not.toBe(appleCalendarNativeKey('a', 'b:c'));
    expect(appleCalendarNativeKey('ext"1', '1000')).toBe('["ext\\"1","1000"]');
  });
});
