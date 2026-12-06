/** google-calendar source payloads and their validator (refactoring-roadmap-2026-10 S3). */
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
/**
 * A Google Calendar start or end as Google reported it: an instant for a timed
 * event (with its IANA zone when reported), or a date for an all-day event,
 * whose end date is exclusive. Never both.
 */
export interface GoogleCalendarTime {
  instant: number | null;
  date: string | null;
  timeZone: string | null;
}
/** One party to an occurrence, in the role Google gave it. `value` is the lowercased email. */
export interface GoogleCalendarParticipant {
  role: 'organizer' | 'creator' | 'attendee';
  email: string;
  value: string;
  name: string | null;
  self: boolean;
  /** A room or other resource: never a counterpart for context. */
  resource: boolean;
  optional: boolean;
  responseStatus: string | null;
  comment: string | null;
  additionalGuests: number | null;
}
/** A Drive file linked from the event: metadata only, never downloaded. */
export interface GoogleCalendarAttachment {
  title: string;
  url: string;
  mimeType: string | null;
  fileId: string | null;
}
/** The recurrence lines of an occurrence's series, or why they are missing. */
export type GoogleCalendarSeries =
  | {
      state: 'fetched';
      recurrence: string[];
      updatedAt: number | null;
    }
  | {
      state: 'unavailable';
    };
export const GOOGLE_CALENDAR_STATUSES = ['confirmed', 'tentative', 'cancelled'] as const;
/**
 * One occurrence on one calendar. The connector's `nativeKey` is
 * `googleCalendarNativeKey(calendarId, eventId)`: Google scopes event ids
 * to a calendar.
 */
export type GoogleCalendarPayload = BasePayload & {
  source: 'google-calendar';
  calendarId: string;
  eventId: string;
  /** The calendar as listed now; stored once per calendar. */
  calendar: {
    summary: string;
    timeZone: string | null;
    accessRole: string;
    primary: boolean;
  };
  icalUid: string | null;
  status: (typeof GOOGLE_CALENDAR_STATUSES)[number];
  /** When Brief first learned the occurrence was cancelled; null unless cancelled. */
  cancelledAt: number | null;
  eventType: string;
  seriesId: string | null;
  /** The occurrence's original start as Google reported it (RFC 3339 or date). */
  originalStart: string | null;
  series: GoogleCalendarSeries | null;
  start: GoogleCalendarTime;
  end: GoogleCalendarTime;
  allDay: boolean;
  location: string | null;
  conference: {
    name: string | null;
    uri: string;
  } | null;
  transparency: string | null;
  visibility: string | null;
  attendeesOmitted: boolean;
  createdAt: number | null;
  updatedAt: number | null;
  participants: GoogleCalendarParticipant[];
  attachments: GoogleCalendarAttachment[];
};
/** A Google Calendar occurrence's native key: unambiguous whatever characters an id holds. */
export function googleCalendarNativeKey(calendarId: string, eventId: string): string {
  return JSON.stringify([calendarId, eventId]);
}
/** The `google-calendar` payload's own checks; `validatePayload` runs them after `validateBasePayload`. */
export function validateGoogleCalendarPayload(
  value: PayloadFields,
): asserts value is PayloadFields & GoogleCalendarPayload {
  // The connector builds nativeKey with googleCalendarNativeKey; the
  // repository's UNIQUE(account, calendar, event) refuses a second key.
  key(value.calendarId);
  key(value.eventId);
  requireSource(value.timestamp !== null, 'google-calendar-missing-start');
  object(value.calendar);
  text(value.calendar.summary);
  nullableText(value.calendar.timeZone);
  key(value.calendar.accessRole);
  requireSource(typeof value.calendar.primary === 'boolean', 'invalid-calendar');
  nullableText(value.icalUid);
  requireSource(
    GOOGLE_CALENDAR_STATUSES.some((s) => s === value.status),
    'invalid-event-status',
  );
  optionalDate(value.cancelledAt);
  requireSource((value.status === 'cancelled') === (value.cancelledAt !== null), 'invalid-cancelled-at');
  key(value.eventType);
  nullableText(value.seriesId);
  nullableText(value.originalStart);
  requireSource((value.seriesId === null) === (value.series === null), 'invalid-series');
  if (value.series !== null) {
    object(value.series);
    if (value.series.state === 'fetched') {
      list(value.series.recurrence);
      value.series.recurrence.forEach(text);
      optionalDate(value.series.updatedAt);
    } else requireSource(value.series.state === 'unavailable', 'invalid-series');
  }
  requireSource(typeof value.allDay === 'boolean', 'invalid-event');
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
    }
  };
  time(value.start);
  time(value.end);
  const start = value.start as unknown as GoogleCalendarTime,
    end = value.end as unknown as GoogleCalendarTime;
  requireSource(
    value.allDay ? String(end.date) >= String(start.date) : Number(end.instant) >= Number(start.instant),
    'invalid-event-time',
  );
  // An all-day occurrence is ordered by the date key of its start date, never a zone's midnight.
  if (value.allDay) requireSource(value.timestamp === allDayKeyOrNull(String(start.date)), 'invalid-event-time');
  nullableText(value.location);
  if (value.conference !== null) {
    object(value.conference);
    nullableText(value.conference.name);
    key(value.conference.uri);
  }
  nullableText(value.transparency);
  nullableText(value.visibility);
  requireSource(typeof value.attendeesOmitted === 'boolean', 'invalid-event');
  optionalDate(value.createdAt);
  optionalDate(value.updatedAt);
  list(value.participants);
  for (const participant of value.participants) {
    object(participant);
    requireSource(
      participant.role === 'organizer' || participant.role === 'creator' || participant.role === 'attendee',
      'invalid-role',
    );
    key(participant.email);
    key(participant.value);
    requireSource(participant.value === String(participant.email).trim().toLowerCase(), 'invalid-identifier');
    nullableText(participant.name);
    for (const flag of ['self', 'resource', 'optional'])
      requireSource(typeof participant[flag] === 'boolean', 'invalid-participant');
    nullableText(participant.responseStatus);
    nullableText(participant.comment);
    requireSource(
      participant.additionalGuests === null ||
        (Number.isSafeInteger(participant.additionalGuests) && Number(participant.additionalGuests) >= 0),
      'invalid-participant',
    );
  }
  list(value.attachments);
  for (const attachment of value.attachments) {
    object(attachment);
    text(attachment.title);
    key(attachment.url);
    nullableText(attachment.mimeType);
    nullableText(attachment.fileId);
  }
}
