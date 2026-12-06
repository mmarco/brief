/**
 * EventKit occurrence → Apple Calendar source payload.
 *
 * Pure: no I/O, no native objects, no clock beyond the `learnedAt` the caller
 * injects for a first-seen cancellation. Runs in the backfill worker.
 *
 * What this mapper will NOT do:
 *   - invent a time. An occurrence EventKit gives no usable start is refused,
 *     never stored at the epoch.
 *   - invent a zone. A timed event EventKit reports without one is `floating`
 *     and says so; it is not silently given the Mac's zone.
 *   - invent recurrence. Rules go through `recurrence.ts`, which reports
 *     `unavailable` for a shape it cannot express.
 *   - touch Contacts. Parties are stored as EventKit reported them
 *     (`dec-426dcecb`, `dec-e53ad792` hold trivially on this path).
 */
import {
  appleCalendarNativeKey,
  type AppleCalendarKind,
  type AppleCalendarParticipant,
  type SourcePayloads,
} from '../../source/contract.js';
import { classifyParticipants } from '../../index/classify-context.js';
import { calendarNotesFormat } from '../../shared/node/calendarNotes.js';
import { allDayKey } from '../../shared/web/allDayDate.js';
import type { RawEvent, RawParticipant } from './native/index.js';
import { occurrenceKey } from './occurrence.js';
import { seriesFromRules } from './recurrence.js';

export type AppleCalendarPayload = SourcePayloads['apple-calendar'];

/** EKEventStatus, EKEventAvailability and the EKParticipant enums, named. */
const EVENT_STATUS = ['none', 'confirmed', 'tentative', 'canceled'] as const;
const PARTICIPANT_STATUS = [
  'unknown',
  'pending',
  'accepted',
  'declined',
  'tentative',
  'delegated',
  'completed',
  'in process',
] as const;
const PARTICIPANT_ROLE = ['unknown', 'required', 'optional', 'chair', 'non-participant'] as const;
const PARTICIPANT_TYPE = ['unknown', 'person', 'room', 'resource', 'group'] as const;
/** EKEventAvailability starts at -1 (not supported), so it is looked up one place over. */
const AVAILABILITY = ['not supported', 'busy', 'free', 'tentative', 'unavailable'] as const;
/** EKCalendarType raw values. */
const CALENDAR_KINDS: readonly AppleCalendarKind[] = ['local', 'caldav', 'exchange', 'subscription', 'birthday'];

const named = (names: readonly string[], n: number): string => names[n] ?? 'unknown';
const text = (value: string): string | null => (value.trim() === '' ? null : value);
/** EventKit reports a missing date as 0; that is absent, not 1970. */
const optionalMs = (ms: number): number | null => (Number.isFinite(ms) && ms !== 0 ? Math.round(ms) : null);
/** Whole unix milliseconds: NSDate's sub-millisecond precision is not identity. */
const wholeMs = (ms: number): number => Math.round(ms);
const ALL_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function calendarKind(type: number): AppleCalendarKind {
  return CALENDAR_KINDS[type] ?? 'unknown';
}

/**
 * A party as stored. A person keeps its `mailto:` address and its lowercased
 * email; a room or other resource keeps its `urn:apple:resource:` URL as both,
 * so nothing downstream mistakes it for an address.
 */
export function mapParticipant(
  p: RawParticipant,
  role: AppleCalendarParticipant['role'],
): AppleCalendarParticipant | null {
  const address = p.url.trim();
  if (address === '') return null;
  const type = named(PARTICIPANT_TYPE, p.type);
  const email = /^mailto:/i.test(address) ? address.slice('mailto:'.length).trim().toLowerCase() : null;
  const resource = type === 'room' || type === 'resource' || email === null;
  return {
    role,
    address,
    value: email !== null && email.includes('@') ? email : address.toLowerCase(),
    name: text(p.name),
    self: p.isCurrentUser,
    resource,
    participantStatus: named(PARTICIPANT_STATUS, p.status),
    participantRole: named(PARTICIPANT_ROLE, p.role),
    participantType: type,
  };
}

/** A total, locale-independent order, so equal addresses still sort the same way every time. */
function compareParticipants(a: AppleCalendarParticipant, b: AppleCalendarParticipant): number {
  const keys = (p: AppleCalendarParticipant): string[] => [
    p.value,
    p.address,
    p.name ?? '',
    p.participantStatus,
    p.participantRole,
    p.participantType,
    String(p.self),
    String(p.resource),
  ];
  const x = keys(a),
    y = keys(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

export interface MapEventOptions {
  /** `calendar-account:<EKSource.sourceIdentifier>` of the account being walked. */
  accountKey: string;
  /** Work domains for the shared classifier. */
  workDomains: readonly string[];
  /** The user's own address, dropped from the counterpart set when known. */
  selfEmail?: string | null;
  /** Every Google account address Brief holds (src/db/contacts/ownAddresses.ts), read by the driver once per run. Never counterparts. */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
  /** The payload of this occurrence as already stored, for a cancellation Brief has already learned. */
  stored?: Pick<AppleCalendarPayload, 'cancelledAt'> | undefined;
  /** When this run read the store: stamped on a cancellation seen for the first time. */
  learnedAt: number;
}

/**
 * One occurrence, or null when it cannot be stored truthfully: no external id,
 * no calendar, or no usable start. The caller counts a null against the slice's
 * `raw > mapped` line rather than dropping it silently.
 */
export function mapRawSourceEvent(raw: RawEvent, options: MapEventOptions): AppleCalendarPayload | null {
  if (!raw.externalId || !raw.calendarIdentifier || !raw.sourceIdentifier) return null;
  if (!Number.isFinite(raw.startMs) || raw.startMs === 0) return null;

  const zone = text(raw.timeZone);
  const floating = !raw.allDay && zone === null;
  // An all-day event's dates are the store's own notation: the first day and
  // the day after the last, which the binding reads in EventKit's zone
  // (fix-all-day-calendar-dates). They are never worked out of an instant here,
  // and an all-day event without them is refused rather than guessed.
  if (raw.allDay && !(ALL_DAY.test(raw.startDay) && ALL_DAY.test(raw.endDay) && raw.endDay > raw.startDay)) return null;
  const key = occurrenceKey(raw);

  // A timed event stores instants; an all-day event stores dates, its end date
  // exclusive, so neither shifts with the Mac's zone.
  const startMs = wholeMs(raw.startMs);
  const endMs = Number.isFinite(raw.endMs) && raw.endMs >= raw.startMs ? wholeMs(raw.endMs) : startMs;
  const start = raw.allDay
    ? { instant: null, date: raw.startDay, timeZone: zone }
    : { instant: startMs, date: null, timeZone: floating ? null : zone };
  const end = raw.allDay
    ? { instant: null, date: raw.endDay, timeZone: zone }
    : { instant: endMs, date: null, timeZone: floating ? null : zone };
  // The ordering key: the start instant, or for an all-day event its start
  // date as the all-day date key, which no time zone moves.
  const timestamp = raw.allDay ? allDayKey(raw.startDay) : startMs;

  const status = named(EVENT_STATUS, raw.status) as AppleCalendarPayload['status'];
  const cancelledAt = status === 'canceled' ? (options.stored?.cancelledAt ?? options.learnedAt) : null;

  const organizer = raw.organizer ? mapParticipant(raw.organizer, 'organizer') : null;
  // EventKit's attendee order is not stable: after a relaunch it returned the
  // same three attendees reordered, and the payload fingerprint turned that
  // into a revision (real-source acceptance, 2026-09-21). Sort into one order.
  const attendees = raw.attendees
    .map((a) => mapParticipant(a, 'attendee'))
    .filter((p): p is AppleCalendarParticipant => p !== null)
    .sort(compareParticipants);
  const participants = organizer === null ? attendees : [organizer, ...attendees];

  // Context comes from the shared classifier over the counterparts: people
  // other than the user, never rooms. The legacy mapper tagged every calendar
  // row `ambiguous` (docs/designs/calendar-data.md §5); this path classifies,
  // as Google Calendar does. D42 is unaffected.
  const counterparts = participants.filter((p) => !p.self && !p.resource).map((p) => p.value);
  const context = classifyParticipants(
    counterparts,
    {
      account: options.selfEmail ?? null,
      addresses: options.ownAddresses ?? [],
      personal: options.personalAddresses ?? [],
    },
    options.workDomains,
  );

  const notes = raw.notes;
  const series = seriesFromRules(raw.recurrenceRules, optionalMs(raw.lastModifiedMs));
  const seriesId = series === null ? null : raw.externalId;
  const originalStart = optionalMs(raw.occurrenceStartMs);

  return {
    source: 'apple-calendar',
    nativeKey: appleCalendarNativeKey(raw.externalId, key),
    accountKey: options.accountKey,
    externalId: raw.externalId,
    occurrenceKey: key,
    eventIdentifier: text(raw.eventIdentifier),
    calendarId: raw.calendarIdentifier,
    calendar: {
      title: raw.calendarTitle,
      kind: calendarKind(raw.calendarType),
      immutable: raw.calendarImmutable,
      subscribed: raw.calendarSubscribed,
    },
    status,
    cancelledAt,
    availability: named(AVAILABILITY, raw.availability + 1),
    detached: raw.isDetached,
    seriesId,
    originalStart: originalStart === null ? null : String(originalStart),
    series,
    start,
    end,
    allDay: raw.allDay,
    floating,
    location: text(raw.location),
    structuredLocation: text(raw.structuredLocationTitle),
    createdAt: optionalMs(raw.creationMs),
    modifiedAt: optionalMs(raw.lastModifiedMs),
    participants,
    context,
    title: text(raw.title),
    timestamp,
    // The raw notes are stored as EventKit gave them, with the format the one
    // shared calendar-notes rule detects; every common read sanitizes them.
    body: notes,
    bodyFormat: calendarNotesFormat(notes),
    bodyStatus: notes.trim() === '' ? 'source-empty' : 'ok',
    ...(text(raw.url) === null ? {} : { deepLink: raw.url }),
  };
}
