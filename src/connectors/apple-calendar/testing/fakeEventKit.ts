/**
 * A test-only EventKit stub. TEST HARNESS, NOT A FIXTURE: Apple Calendar has
 * no `BRIEF_*_FIXTURE` and nothing in the product can fake a calendar (user
 * decision; see the change's design D11). `no-fixture.test.ts` fails if any
 * production module imports this file.
 *
 * It honours the binding's own contract, so a unit test cannot pass where the
 * real binding would throw:
 *   - no access means an EMPTY list, never an error — that silence is the
 *     whole reason the connector refuses before reading;
 *   - an empty `calendarIdentifiers` array is rejected;
 *   - a fetch returns only occurrences of the requested calendars that start
 *     inside [startMs, endMs), the way EventKit's date predicate does.
 */
import type {
  AuthStatus,
  CalendarDiagnostics,
  NativeCalendar,
  RawCalendar,
  RawEvent,
  RawParticipant,
} from '../native/index.js';
import { nextCivilDate, zonedMidnightMs } from '../../../shared/node/time.js';

export interface FakeEventKitOptions {
  status?: AuthStatus;
  calendars?: RawCalendar[];
  events?: RawEvent[];
  /** Called with each fetch's range and scope; also where a test can throw. */
  onFetch?: (startMs: number, endMs: number, calendarIdentifiers?: readonly string[]) => void;
}
export interface FakeEventKit extends NativeCalendar {
  /** Every fetch this run made, for asserting slices and scoping. */
  readonly fetches: Array<{ startMs: number; endMs: number; calendarIdentifiers?: readonly string[] }>;
  setEvents(events: RawEvent[]): void;
  setStatus(status: AuthStatus): void;
}

export function fakeCalendar(over: Partial<RawCalendar> = {}): RawCalendar {
  return {
    identifier: 'cal-1',
    title: 'Work',
    type: 1,
    immutable: false,
    subscribed: false,
    allowsModifications: true,
    accountIdentifier: 'ICLOUD-1',
    accountTitle: 'iCloud',
    accountType: 2,
    ...over,
  };
}
export function fakeParticipant(over: Partial<RawParticipant> = {}): RawParticipant {
  return {
    name: 'Anna Lopez',
    url: 'mailto:anna@example.com',
    status: 2,
    role: 1,
    type: 1,
    isCurrentUser: false,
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

/**
 * An all-day occurrence the way EventKit reports one: no zone, starting at
 * midnight and ending at the LAST MOMENT (23:59:59) of its last day in the
 * Mac's zone (`zone`), with the binding's `startDay` and exclusive `endDay`.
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

export function createFakeEventKit(options: FakeEventKitOptions = {}): FakeEventKit {
  let status: AuthStatus = options.status ?? 'fullAccess';
  let events = options.events ?? [];
  const calendars = options.calendars ?? [fakeCalendar()];
  const fetches: Array<{ startMs: number; endMs: number; calendarIdentifiers?: readonly string[] }> = [];
  const authorized = (): boolean => status === 'fullAccess';
  return {
    fetches,
    setEvents(next) {
      events = next;
    },
    setStatus(next) {
      status = next;
    },
    getAuthStatus: () => status,
    diagnostics: (): CalendarDiagnostics => ({
      status: { notDetermined: 0, restricted: 1, denied: 2, fullAccess: 3, writeOnly: 4 }[status],
      calendars: authorized() ? calendars.length : 0,
      sources: authorized() ? new Set(calendars.map((c) => c.accountIdentifier)).size : 0,
    }),
    // Without access EventKit hands back an empty list, not an error.
    listCalendars: () => (authorized() ? calendars.map((c) => ({ ...c })) : []),
    fetchEventsInRange: async (startMs, endMs, calendarIdentifiers) => {
      if (calendarIdentifiers !== undefined && calendarIdentifiers.length === 0)
        throw new TypeError('fetchEventsInRange calendarIdentifiers must not be empty');
      fetches.push(calendarIdentifiers === undefined ? { startMs, endMs } : { startMs, endMs, calendarIdentifiers });
      options.onFetch?.(startMs, endMs, calendarIdentifiers);
      if (!authorized()) return [];
      const scope = calendarIdentifiers === undefined ? null : new Set(calendarIdentifiers);
      return events
        .filter((e) => (scope === null || scope.has(e.calendarIdentifier)) && e.startMs >= startMs && e.startMs < endMs)
        .map((e) => ({ ...e }));
    },
    subscribeChanges: () => () => {},
  };
}
