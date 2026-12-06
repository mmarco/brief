/** apple-calendar source payloads and their validator (refactoring-roadmap-2026-10 S3). */
import {
  requireSource,
  object,
  text,
  key,
  date,
  optionalDate,
  nullableText,
  list,
  allDayKeyOrNull,
  type PayloadFields,
} from '../checks';
import type { BasePayload } from './base';
/** EKCalendarType, named. `unknown` covers a type a later macOS adds. */
export const APPLE_CALENDAR_KINDS = ['local', 'caldav', 'exchange', 'subscription', 'birthday', 'unknown'] as const;
export type AppleCalendarKind = (typeof APPLE_CALENDAR_KINDS)[number];
/** EKEventStatus, named. EventKit's own spelling is "canceled" (one l). */
export const APPLE_CALENDAR_STATUSES = ['none', 'confirmed', 'tentative', 'canceled'] as const;
/**
 * An Apple Calendar start or end as EventKit reported it: an instant for a
 * timed event, with its IANA zone unless the event floats, or a date for an
 * all-day event, whose end date is exclusive. Never both.
 */
export interface AppleCalendarTime {
  instant: number | null;
  date: string | null;
  timeZone: string | null;
}
/**
 * One party to an occurrence. `address` is the EKParticipant URL as reported
 * (`mailto:…` for a person, `urn:apple:resource:…` for a room); `value` is its
 * lowercased email, or the address itself for a resource. EventKit's enums
 * arrive named, never as raw integers.
 */
export interface AppleCalendarParticipant {
  role: 'organizer' | 'attendee';
  address: string;
  value: string;
  name: string | null;
  self: boolean;
  /** A room or other resource: never a counterpart for context. */
  resource: boolean;
  participantStatus: string;
  participantRole: string;
  participantType: string;
}
/** A series' recurrence lines, or why they are missing (a rule recurrence.ts cannot express). */
export type AppleCalendarSeries =
  | {
      state: 'fetched';
      recurrence: string[];
      updatedAt: number | null;
    }
  | {
      state: 'unavailable';
    };
/**
 * One EventKit occurrence. `nativeKey` is
 * `appleCalendarNativeKey(externalId, occurrenceKey)`: the calendar item's
 * external id plus the occurrence, scoped to the account. The calendar is
 * a field, never identity — a full calendar resync replaces its
 * identifier (`dec-5aa0e00a`).
 */
export type AppleCalendarPayload = BasePayload & {
  source: 'apple-calendar';
  /** `calendar-account:<EKSource.sourceIdentifier>`; guards cross-account writes. */
  accountKey: string;
  externalId: string;
  occurrenceKey: string;
  /** EKEvent.eventIdentifier: per-occurrence and less stable, kept for verification only. */
  eventIdentifier: string | null;
  calendarId: string;
  calendar: {
    title: string;
    kind: AppleCalendarKind;
    immutable: boolean;
    subscribed: boolean;
  };
  status: (typeof APPLE_CALENDAR_STATUSES)[number];
  /** When Brief first learned EventKit reported it canceled; null unless canceled. */
  cancelledAt: number | null;
  availability: string;
  /** This occurrence of a recurring event was edited on its own. */
  detached: boolean;
  seriesId: string | null;
  /** The occurrence's original start in its series (instant or date), as text. */
  originalStart: string | null;
  series: AppleCalendarSeries | null;
  start: AppleCalendarTime;
  end: AppleCalendarTime;
  allDay: boolean;
  /** A timed event EventKit reported without a zone: it follows the Mac's. */
  floating: boolean;
  location: string | null;
  structuredLocation: string | null;
  createdAt: number | null;
  modifiedAt: number | null;
  participants: AppleCalendarParticipant[];
};
/**
 * An Apple Calendar occurrence's native key: the calendar item's external id
 * plus its occurrence key, unambiguous whatever characters either holds.
 */
export function appleCalendarNativeKey(externalId: string, occurrenceKey: string): string {
  return JSON.stringify([externalId, occurrenceKey]);
}
/** The `apple-calendar` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateAppleCalendarPayload(
  value: PayloadFields,
): asserts value is PayloadFields & AppleCalendarPayload {
  key(value.accountKey);
  key(value.externalId);
  key(value.occurrenceKey);
  nullableText(value.eventIdentifier);
  key(value.calendarId);
  const calendar = value.calendar;
  object(calendar);
  text(calendar.title);
  requireSource(
    APPLE_CALENDAR_KINDS.some((k) => k === calendar.kind),
    'invalid-calendar',
  );
  for (const flag of ['immutable', 'subscribed'])
    requireSource(typeof calendar[flag] === 'boolean', 'invalid-calendar');
  requireSource(
    APPLE_CALENDAR_STATUSES.some((st) => st === value.status),
    'invalid-event-status',
  );
  optionalDate(value.cancelledAt);
  requireSource((value.status === 'canceled') === (value.cancelledAt !== null), 'invalid-cancelled-at');
  key(value.availability);
  requireSource(typeof value.detached === 'boolean', 'invalid-event');
  nullableText(value.seriesId);
  nullableText(value.originalStart);
  // A series' rules ride with its occurrences; a non-recurring
  // occurrence carries neither.
  requireSource((value.seriesId === null) === (value.series === null), 'invalid-series');
  if (value.series !== null) {
    object(value.series);
    if (value.series.state === 'fetched') {
      list(value.series.recurrence);
      value.series.recurrence.forEach(text);
      optionalDate(value.series.updatedAt);
    } else requireSource(value.series.state === 'unavailable', 'invalid-series');
  }
  requireSource(typeof value.allDay === 'boolean' && typeof value.floating === 'boolean', 'invalid-event');
  requireSource(!(value.allDay && value.floating), 'invalid-event-time');
  const time = (t: unknown): void => {
    object(t);
    nullableText(t.timeZone);
    if (value.allDay) {
      requireSource(
        t.instant === null && typeof t.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.date),
        'invalid-event-time',
      );
    } else {
      requireSource(t.date === null, 'invalid-event-time');
      date(t.instant);
      // A floating event has no zone; a zoned one must name it.
      requireSource(value.floating ? t.timeZone === null : typeof t.timeZone === 'string', 'invalid-event-time');
    }
  };
  time(value.start);
  time(value.end);
  const start = value.start as unknown as AppleCalendarTime,
    end = value.end as unknown as AppleCalendarTime;
  requireSource(
    value.allDay ? String(end.date) >= String(start.date) : Number(end.instant) >= Number(start.instant),
    'invalid-event-time',
  );
  // The ordering key is the start instant, or the all-day date key of
  // the start date: an occurrence without one cannot be stored.
  requireSource(value.timestamp !== null, 'invalid-event-time');
  if (value.allDay) requireSource(value.timestamp === allDayKeyOrNull(String(start.date)), 'invalid-event-time');
  nullableText(value.location);
  nullableText(value.structuredLocation);
  optionalDate(value.createdAt);
  optionalDate(value.modifiedAt);
  list(value.participants);
  for (const participant of value.participants) {
    object(participant);
    requireSource(participant.role === 'organizer' || participant.role === 'attendee', 'invalid-role');
    key(participant.address);
    key(participant.value);
    nullableText(participant.name);
    for (const flag of ['self', 'resource'])
      requireSource(typeof participant[flag] === 'boolean', 'invalid-participant');
    for (const field of ['participantStatus', 'participantRole', 'participantType']) key(participant[field]);
  }
}
