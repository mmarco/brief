/**
 * Typed surface over the EventKit native binding.
 *
 * The actual `.node` artifact is built from `binding.gyp` + `src/calendar.mm`
 * during `npm install` (the binding's own `gypfile: true` triggers
 * node-gyp), and re-built for Electron's ABI by `electron-builder
 * install-app-deps`.
 *
 * Tests never import the real native module; they pass a `NativeCalendar`
 * stub through DI to AppleCalendarConnector.
 *
 * Read-only by design. This binding is Brief's only source of Calendar
 * authorization status (docs/designs/calendar-data.md, 4A); node-mac-permissions
 * only shows the prompt.
 */

import { createRequire } from 'node:module';
import { APPLE_NATIVE_BINDINGS, nativeBindingModule } from '../../../shared/node/nativeBinding.js';

/** An EKParticipant: an attendee or the organizer. Enums are raw EventKit numbers. */
export interface RawParticipant {
  /** EKParticipant.name, '' when absent. */
  name: string;
  /** EKParticipant.URL: `mailto:…` for people, `urn:apple:resource:…` for rooms. */
  url: string;
  /** EKParticipantStatus: 0 unknown, 1 pending, 2 accepted, 3 declined, 4 tentative, 5 delegated, 6 completed, 7 in process. */
  status: number;
  /** EKParticipantRole: 0 unknown, 1 required, 2 optional, 3 chair, 4 non-participant. */
  role: number;
  /** EKParticipantType: 0 unknown, 1 person, 2 room, 3 resource, 4 group. */
  type: number;
  isCurrentUser: boolean;
}

/** One day a weekly/monthly/yearly rule names. `weekNumber` is 0 unless the rule positions the day within a month or year. */
export interface RawRecurrenceDay {
  /** EKWeekday: 1 Sunday … 7 Saturday. */
  dayOfTheWeek: number;
  weekNumber: number;
}

/**
 * One EKRecurrenceRule as its structured fields. EventKit publishes no RRULE
 * string, so the binding never invents one: `recurrence.ts` serializes these
 * into RFC 5545 lines and reports `unavailable` for a shape it cannot express.
 */
export interface RawRecurrenceRule {
  /** EKRecurrenceFrequency: 0 daily, 1 weekly, 2 monthly, 3 yearly. */
  frequency: number;
  interval: number;
  /** EKWeekday of the week's first day, 0 when the rule does not set one. */
  firstDayOfTheWeek: number;
  daysOfTheWeek: RawRecurrenceDay[];
  daysOfTheMonth: number[];
  daysOfTheYear: number[];
  weeksOfTheYear: number[];
  monthsOfTheYear: number[];
  setPositions: number[];
  /** The rule ends after this many occurrences; null when it does not. */
  endCount: number | null;
  /** The rule ends on this instant; null when it does not. */
  endDateMs: number | null;
}

/**
 * One event calendar and the account (EKSource) that owns it. `accountIdentifier`
 * is what an Apple Calendar source account is keyed on; `identifier` is not,
 * because a full calendar resync replaces it (`dec-5aa0e00a`).
 */
export interface RawCalendar {
  identifier: string;
  title: string;
  /** EKCalendarType: 0 local, 1 CalDAV, 2 Exchange, 3 subscription, 4 birthday. */
  type: number;
  immutable: boolean;
  subscribed: boolean;
  allowsModifications: boolean;
  accountIdentifier: string;
  accountTitle: string;
  /** EKSourceType: 0 local, 1 Exchange, 2 CalDAV, 3 MobileMe, 4 subscribed, 5 birthdays. */
  accountType: number;
}

/** One occurrence as EventKit returns it. Strings are '' when EventKit has nil. */
export interface RawEvent {
  /**
   * EKEvent.calendarItemExternalIdentifier — stable across launches AND
   * stable across recurring occurrences (every occurrence shares the
   * same id). The row id is `apple-calendar:<externalId>:<occurrence>`
   * (event-mapper.ts calendarContentId); `calendarIdentifier` stays out of it
   * because a full calendar sync loses it.
   */
  externalId: string;
  /** EKEvent.eventIdentifier — per-occurrence id, less stable than externalId. */
  eventIdentifier: string;
  title: string;
  location: string;
  /** EKStructuredLocation.title, often the place name the location string omits. */
  structuredLocationTitle: string;
  notes: string;
  /** EKCalendarItem.URL, where invites usually carry the video link. */
  url: string;
  /** IANA name of EKCalendarItem.timeZone; '' for a floating event. */
  timeZone: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  /**
   * An all-day event's first day (`YYYY-MM-DD`) and the day after its last,
   * as EventKit resolved them in its own zone (the binding reads them, so no
   * date is ever worked out of `startMs`/`endMs`). '' for a timed event.
   */
  startDay: string;
  endDay: string;
  /** EKEvent.isDetached: this occurrence of a recurring event was edited on its own. */
  isDetached: boolean;
  hasRecurrenceRules: boolean;
  /** EKEventStatus raw value: 0 none, 1 confirmed, 2 tentative, 3 canceled. */
  status: number;
  /** EKEventAvailability raw value: -1 not supported, 0 busy, 1 free, 2 tentative, 3 unavailable. */
  availability: number;
  calendarTitle: string;
  calendarIdentifier: string;
  /** EKCalendarType raw value; see RawCalendar.type. */
  calendarType: number;
  calendarSubscribed: boolean;
  calendarImmutable: boolean;
  /** EKSource.title of the calendar's account: "iCloud", "Exchange", "On My Mac". */
  sourceTitle: string;
  /** EKSource.sourceIdentifier: the key the Apple Calendar source account uses. */
  sourceIdentifier: string;
  /** EKSourceType raw value; see RawCalendar.accountType. */
  sourceType: number;
  attendees: RawParticipant[];
  organizer: RawParticipant | null;
  /** ms since epoch from EKCalendarItem.creationDate. */
  creationMs: number;
  /** ms since epoch from EKEvent.lastModifiedDate. */
  lastModifiedMs: number;
  /**
   * ms since epoch from EKEvent.occurrenceDate — this occurrence's ORIGINAL
   * start in its series, which a detached occurrence keeps while `startMs`
   * moves. 0 when EventKit has none; treat 0 as absent, never as 1970.
   */
  occurrenceStartMs: number;
  /** The series' rules, empty for a non-recurring event. */
  recurrenceRules: RawRecurrenceRule[];
}

/** EKAuthorizationStatus by name. Only `fullAccess` reads events. */
export type AuthStatus = 'fullAccess' | 'writeOnly' | 'denied' | 'restricted' | 'notDetermined';

/**
 * What `diagnostics()` reports (docs/designs/calendar-data.md §3): the raw
 * status and counts only, so it is safe to log.
 */
export interface CalendarDiagnostics {
  /** Raw EKAuthorizationStatus: 0 notDetermined, 1 restricted, 2 denied, 3 fullAccess, 4 writeOnly. */
  status: number;
  /** Event calendars a fresh EKEventStore sees. */
  calendars: number;
  /** Sources (iCloud, Exchange, On My Mac) a fresh EKEventStore sees. */
  sources: number;
}

const RAW_AUTH_STATUS_NAMES = ['notDetermined', 'restricted', 'denied', 'fullAccess', 'writeOnly'] as const;

/** The EKTypes.h name of a raw EKAuthorizationStatus, or `unknown(<n>)`. */
export function rawAuthStatusName(status: number): string {
  return RAW_AUTH_STATUS_NAMES[status] ?? `unknown(${status})`;
}

export interface NativeCalendar {
  getAuthStatus(): AuthStatus;
  /** The raw authorization status and what a fresh store can see. Never event data. */
  diagnostics(): CalendarDiagnostics;
  /** Every event calendar with its owning account. Metadata only, never an event. */
  listCalendars(): RawCalendar[];
  /**
   * Occurrences in [startMs, endMs). `calendarIdentifiers` scopes the read to
   * one account's calendars; omit it for every calendar. An EMPTY array is
   * rejected rather than read as "all calendars", because EventKit treats a
   * nil scope as every calendar and the mistake would import another
   * account's events under this one.
   */
  fetchEventsInRange(startMs: number, endMs: number, calendarIdentifiers?: readonly string[]): Promise<RawEvent[]>;
  /** Subscribe to EKEventStoreChangedNotification. Returns an unsubscribe handle. */
  subscribeChanges(cb: () => void): () => void;
}

let cached: NativeCalendar | null = null;

/**
 * Load the native binding. Throws on non-darwin platforms or when the
 * binding hasn't been rebuilt for the current ABI. Production callers
 * wrap this in a try/catch and surface the failure as a connector
 * `error` status in Settings — the rest of Brief still works without
 * the Calendar binding.
 */
export function loadNative(): NativeCalendar {
  if (cached) return cached;
  if (process.platform !== 'darwin') {
    throw new Error('apple-calendar native binding is darwin-only');
  }
  const requireFn = createRequire(import.meta.url);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  // A packaged build requires its Resources copy (nativeBindingModule).
  const native = requireFn(nativeBindingModule(APPLE_NATIVE_BINDINGS.calendar)) as NativeCalendar;
  cached = native;
  return native;
}
