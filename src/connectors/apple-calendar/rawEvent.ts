/**
 * The event shapes Brief maps into Apple Calendar records. They keep the names and numbers of EventKit (EKEvent,
 * EKParticipant, EKRecurrenceRule), because the stored payload kept them; the iCloud Calendar client builds them from
 * the CalDAV answers (add-browser-session-sources D14).
 */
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
   * as the iCloud client gives them from the event's start and its length in
   * days. The mapper never works a date out of `startMs`/`endMs`. '' for a
   * timed event.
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
