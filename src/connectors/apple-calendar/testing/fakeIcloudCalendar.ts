/**
 * A test-only iCloud Calendar client (the seam's `IcloudCalendarReads`, source-client.ts). TEST HARNESS, NOT A FIXTURE:
 * Apple Calendar has no `BRIEF_*_FIXTURE` and nothing in the product can fake a calendar (D10).
 * `no-fixture.test.ts` fails if any production module imports this file.
 *
 * It honours the web app client's contract, so a unit test cannot pass where the real client would not:
 *   - `account()` gives the signed-in Apple Account's address;
 *   - a read returns only occurrences of the requested calendars that start inside [startMs, endMs), the 1 slice of
 *     each occurrence's start.
 */
import type { IcloudCalendarReads } from '../source-client.js';
import type { RawCalendar, RawEvent } from '../rawEvent.js';
import { nextCivilDate, zonedMidnightMs } from '../../../shared/node/time.js';

/** The Apple Account of the fake: the account key of an iCloud Calendar account (D12). */
export const FAKE_ICLOUD_ADDRESS = 'ada@icloud.example';

export interface FakeIcloudCalendarOptions {
  account?: string;
  calendars?: RawCalendar[];
  events?: RawEvent[];
}
export interface FakeIcloudCalendar extends IcloudCalendarReads {
  /** Every range read this run made, for asserting slices and scoping. */
  readonly reads: Array<{ startMs: number; endMs: number; calendarIds: readonly string[] }>;
  setEvents(events: RawEvent[]): void;
}

export function fakeCalendar(over: Partial<RawCalendar> = {}): RawCalendar {
  return {
    identifier: 'cal-1',
    title: 'Work',
    type: 1,
    immutable: false,
    subscribed: false,
    allowsModifications: true,
    accountIdentifier: FAKE_ICLOUD_ADDRESS,
    accountTitle: 'iCloud',
    accountType: 2,
    ...over,
  };
}
export function fakeEvent(over: Partial<RawEvent> = {}): RawEvent {
  const startMs = over.startMs ?? Date.UTC(2026, 4, 12, 15, 0, 0);
  return {
    externalId: 'ext-1',
    eventIdentifier: 'evt-1',
    title: 'Quarterly review',
    location: '',
    structuredLocationTitle: '',
    notes: '',
    url: '',
    timeZone: 'America/New_York',
    startMs,
    endMs: startMs + 3_600_000,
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
    sourceIdentifier: FAKE_ICLOUD_ADDRESS,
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

/**
 * An all-day occurrence in the mapper's input shape: no zone, starting at
 * midnight and ending at the LAST MOMENT (23:59:59) of its last day in the
 * Mac's zone (`zone`), with its `startDay` and exclusive `endDay`.
 */
export function fakeAllDayEvent(
  startDay: string,
  days = 1,
  over: Partial<RawEvent> = {},
  zone = 'America/New_York',
): RawEvent {
  let endDay = startDay;
  for (let i = 0; i < days; i++) endDay = nextCivilDate(endDay)!;
  return fakeEvent({
    timeZone: '',
    allDay: true,
    startDay,
    endDay,
    startMs: zonedMidnightMs(startDay, zone),
    endMs: zonedMidnightMs(endDay, zone) - 1_000,
    ...over,
  });
}

export function createFakeIcloudCalendar(options: FakeIcloudCalendarOptions = {}): FakeIcloudCalendar {
  let events = options.events ?? [];
  const calendars = options.calendars ?? [fakeCalendar()];
  const reads: Array<{ startMs: number; endMs: number; calendarIds: readonly string[] }> = [];
  return {
    reads,
    setEvents(next) {
      events = next;
    },
    account: async () => options.account ?? FAKE_ICLOUD_ADDRESS,
    calendars: async () => calendars.map((c) => ({ ...c })),
    eventsInRange: async (startMs, endMs, calendarIds) => {
      reads.push({ startMs, endMs, calendarIds });
      const scope = new Set(calendarIds);
      return {
        events: events
          .filter((e) => scope.has(e.calendarIdentifier) && e.startMs >= startMs && e.startMs < endMs)
          .map((e) => ({ ...e })),
        setAside: [],
      };
    },
  };
}
