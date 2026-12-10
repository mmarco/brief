/**
 * Google Calendar resource boundary: strict validation of the Calendar API v3
 * responses Brief reads, and the mapping of one expanded occurrence to its
 * typed source payload. Unknown fields are ignored and never stored. Runs in
 * the backfill worker; no I/O here.
 */
import {
  googleCalendarNativeKey,
  type GoogleCalendarAttachment,
  type GoogleCalendarParticipant,
  type GoogleCalendarSeries,
  type GoogleCalendarTime,
  type SourcePayloads,
} from '../../source/contract';
import { classifyParticipants } from '../../index/classify-context';
import { calendarNotesFormat } from '../../shared/node/calendarNotes';
import { allDayKey } from '../../shared/web/allDayDate';
import { invalidResponse } from './errors';
import { entryDigest } from '../shared/itemGuard';

export type GoogleCalendarPayload = SourcePayloads['google-calendar'];

/** A calendar as the calendar list reports it. */
export interface GcalCalendarEntry {
  id: string;
  summary?: string;
  summaryOverride?: string;
  timeZone?: string;
  accessRole: string;
  primary?: boolean;
  hidden?: boolean;
  deleted?: boolean;
}
export interface GcalTime {
  date?: string;
  dateTime?: string;
  timeZone?: string;
}
export interface GcalPerson {
  email?: string;
  displayName?: string;
  self?: boolean;
  organizer?: boolean;
  resource?: boolean;
  optional?: boolean;
  responseStatus?: string;
  comment?: string;
  additionalGuests?: number;
}
/** One event or expanded occurrence. A cancelled entry may carry little more than its id. */
export interface GcalEvent {
  id: string;
  status?: string;
  etag?: string;
  htmlLink?: string;
  created?: string;
  updated?: string;
  summary?: string;
  description?: string;
  location?: string;
  creator?: GcalPerson;
  organizer?: GcalPerson;
  start?: GcalTime;
  end?: GcalTime;
  endTimeUnspecified?: boolean;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GcalTime;
  transparency?: string;
  visibility?: string;
  iCalUID?: string;
  attendees?: GcalPerson[];
  attendeesOmitted?: boolean;
  hangoutLink?: string;
  conferenceData?: {
    entryPoints?: Array<{ entryPointType?: string; uri?: string }>;
    conferenceSolution?: { name?: string };
  };
  attachments?: Array<{ fileUrl?: string; title?: string; mimeType?: string; fileId?: string }>;
  eventType?: string;
}

type Obj = Record<string, unknown>;
function object(v: unknown): asserts v is Obj {
  invalidResponse(v !== null && typeof v === 'object' && !Array.isArray(v));
}
function optional(o: Obj, key: string, type: 'string' | 'boolean' | 'number'): void {
  invalidResponse(o[key] === undefined || typeof o[key] === type);
}
function optionalStrings(o: Obj, keys: readonly string[]): void {
  for (const key of keys) optional(o, key, 'string');
}
function time(v: unknown): void {
  if (v === undefined) return;
  object(v);
  optionalStrings(v, ['date', 'dateTime', 'timeZone']);
}
function person(v: unknown): void {
  if (v === undefined) return;
  object(v);
  optionalStrings(v, ['email', 'displayName', 'responseStatus', 'comment']);
  for (const key of ['self', 'organizer', 'resource', 'optional']) optional(v, key, 'boolean');
  invalidResponse(
    v.additionalGuests === undefined || (Number.isSafeInteger(v.additionalGuests) && Number(v.additionalGuests) >= 0),
  );
}

export function validateCalendarListEntry(value: unknown): GcalCalendarEntry {
  object(value);
  invalidResponse(typeof value.id === 'string' && value.id.length > 0);
  invalidResponse(typeof value.accessRole === 'string' && value.accessRole.length > 0);
  optionalStrings(value, ['summary', 'summaryOverride', 'timeZone']);
  for (const key of ['primary', 'hidden', 'deleted']) optional(value, key, 'boolean');
  return value as unknown as GcalCalendarEntry;
}

export function validateEvent(value: unknown): GcalEvent {
  object(value);
  invalidResponse(typeof value.id === 'string' && value.id.length > 0);
  optionalStrings(value, [
    'status',
    'etag',
    'htmlLink',
    'created',
    'updated',
    'summary',
    'description',
    'location',
    'recurringEventId',
    'transparency',
    'visibility',
    'iCalUID',
    'hangoutLink',
    'eventType',
  ]);
  for (const key of ['endTimeUnspecified', 'attendeesOmitted']) optional(value, key, 'boolean');
  if (value.status !== undefined)
    invalidResponse(['confirmed', 'tentative', 'cancelled'].includes(value.status as string));
  time(value.start);
  time(value.end);
  time(value.originalStartTime);
  person(value.creator);
  person(value.organizer);
  if (value.attendees !== undefined) {
    invalidResponse(Array.isArray(value.attendees));
    value.attendees.forEach(person);
  }
  if (value.recurrence !== undefined)
    invalidResponse(Array.isArray(value.recurrence) && value.recurrence.every((x) => typeof x === 'string'));
  if (value.attachments !== undefined) {
    invalidResponse(Array.isArray(value.attachments));
    for (const a of value.attachments) {
      object(a);
      optionalStrings(a, ['fileUrl', 'title', 'mimeType', 'fileId', 'iconLink']);
    }
  }
  if (value.conferenceData !== undefined) {
    object(value.conferenceData);
    const c = value.conferenceData;
    if (c.entryPoints !== undefined) {
      invalidResponse(Array.isArray(c.entryPoints));
      for (const e of c.entryPoints) {
        object(e);
        optionalStrings(e, ['entryPointType', 'uri']);
      }
    }
    if (c.conferenceSolution !== undefined) {
      object(c.conferenceSolution);
      optionalStrings(c.conferenceSolution, ['name']);
    }
  }
  // An entry that is not cancelled must say when it happens.
  if (value.status !== 'cancelled') {
    const start = value.start as GcalTime | undefined;
    invalidResponse(start !== undefined && (start.dateTime !== undefined) !== (start.date !== undefined));
  }
  return value as unknown as GcalEvent;
}

/** A series master as `events.get` reports it: only its recurrence lines are read. */
export function validateSeries(value: unknown, seriesId: string): { recurrence: string[]; updatedAt: number | null } {
  object(value);
  invalidResponse(value.id === seriesId);
  invalidResponse(
    value.recurrence === undefined ||
      (Array.isArray(value.recurrence) && value.recurrence.every((x) => typeof x === 'string')),
  );
  optional(value, 'updated', 'string');
  return {
    recurrence: (value.recurrence as string[] | undefined) ?? [],
    updatedAt: rfc3339(value.updated as string | undefined),
  };
}

/** The id of an event element of any form, or null. */
export function eventElementId(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return null;
  const id = (value as { id?: unknown }).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/**
 * The UTC day (`YYYY-MM-DD`) on which an event element of any form starts, or null: the day that the retry of the
 * event reads (make-source-imports-resilient D6). An all-day date is its own day. Else the start time, else the
 * original start time of an occurrence.
 */
export function eventStartDay(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return null;
  for (const key of ['start', 'originalStartTime']) {
    const t = (value as Record<string, unknown>)[key];
    if (t === null || typeof t !== 'object') continue;
    const { date, dateTime } = t as { date?: unknown; dateTime?: unknown };
    if (typeof date === 'string' && DATE.test(date)) return date;
    if (typeof dateTime === 'string') {
      const ms = Date.parse(dateTime);
      if (Number.isFinite(ms)) return new Date(ms).toISOString().slice(0, 10);
    }
  }
  return null;
}

/** The fields of an event element that change at each edit of the same event. */
const CHANGING_EVENT_FIELDS: ReadonlySet<string> = new Set(['etag', 'updated', 'sequence']);

/**
 * A digest of the stable fields of an event element of any form (review S5): the element without its etag, its change
 * time and its sequence. An event with no id, or with no start day, gets its set-aside key from it, so each read of the
 * same event gives the same key, wherever its page and its place are.
 */
export function eventDigest(value: unknown): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return entryDigest(value);
  return entryDigest(
    Object.fromEntries(Object.entries(value).filter(([key, v]) => v !== undefined && !CHANGING_EVENT_FIELDS.has(key))),
  );
}

/** RFC 3339 to epoch ms. An unparseable value is refused: the connector sets that 1 event or series aside. */
export function rfc3339(value: string | undefined): number | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  invalidResponse(Number.isFinite(ms) && /^\d{4}-\d{2}-\d{2}T/.test(value));
  return ms;
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** The all-day date key of a reported date. An impossible date (2026-02-30) is refused, and the event is set aside. */
function dateKey(date: string): number {
  try {
    return allDayKey(date);
  } catch {
    invalidResponse(false);
  }
}

/** The calendar as an occurrence payload carries it. */
export function calendarSnapshot(entry: GcalCalendarEntry): GoogleCalendarPayload['calendar'] {
  return {
    summary: entry.summaryOverride ?? entry.summary ?? entry.id,
    timeZone: entry.timeZone ?? null,
    accessRole: entry.accessRole,
    primary: entry.primary === true,
  };
}

/** Event types that are not Content: where the user works that day. */
export const SKIPPED_EVENT_TYPES: ReadonlySet<string> = new Set(['workingLocation']);

/** A calendar address (group, room, import or holiday calendar), never a person. */
function isCalendarAddress(value: string): boolean {
  return /(^|\.)calendar\.google\.com$/.test(value.slice(value.lastIndexOf('@') + 1));
}

export interface MapContext {
  calendarId: string;
  calendar: GoogleCalendarPayload['calendar'];
  /** The verified account address: the user, whatever `self` Google reports. */
  accountKey: string;
  workDomains: readonly string[];
  /** Every Google account address Brief holds (src/db/contacts/ownAddresses.ts), read by the driver once per run. Never counterparts. */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
  /** The series snapshot for an occurrence of a recurring event; null otherwise. */
  series: GoogleCalendarSeries | null;
}

function party(
  role: GoogleCalendarParticipant['role'],
  p: GcalPerson,
  accountKey: string,
): GoogleCalendarParticipant | null {
  const email = p.email?.trim();
  if (!email) return null;
  const value = email.toLowerCase();
  return {
    role,
    email,
    value,
    name: p.displayName ?? null,
    self: p.self === true || value === accountKey,
    resource: p.resource === true,
    optional: p.optional === true,
    responseStatus: p.responseStatus ?? null,
    comment: p.comment ?? null,
    additionalGuests: p.additionalGuests ?? null,
  };
}

function mapTime(t: GcalTime | undefined, fallback: GcalTime): GoogleCalendarTime {
  const v = t ?? fallback;
  if (v.date !== undefined) {
    invalidResponse(DATE.test(v.date));
    return { instant: null, date: v.date, timeZone: v.timeZone ?? null };
  }
  return { instant: rfc3339(v.dateTime), date: null, timeZone: v.timeZone ?? null };
}

/**
 * Map one occurrence that is not cancelled. Returns null for an entry that is
 * not Content (a working-location entry). Cancelled entries go through the
 * connector's cancellation policy instead, since they omit their details.
 */
/** Calendar opens an event link in the browser's default Google account ("Could not find the requested event"
 * for any other): `authuser` names the account the event was read from. */
function accountLink(link: string, account: string): string {
  if (/[?&]authuser=/.test(link)) return link;
  return `${link}${link.includes('?') ? '&' : '?'}authuser=${encodeURIComponent(account)}`;
}

export function mapGoogleCalendarEvent(event: GcalEvent, ctx: MapContext): GoogleCalendarPayload | null {
  invalidResponse(event.status !== 'cancelled');
  const eventType = event.eventType ?? 'default';
  if (SKIPPED_EVENT_TYPES.has(eventType)) return null;
  const start = event.start as GcalTime;
  const allDay = start.date !== undefined;
  const startTime = mapTime(start, start);
  // Google omits the end of an event with no end time; it ends when it starts.
  const endTime = mapTime(event.endTimeUnspecified ? undefined : event.end, start);
  invalidResponse(allDay === (endTime.date !== null));
  // An all-day occurrence is ordered by the all-day date key of its start date:
  // no time zone, the calendar's included, moves it (fix-all-day-calendar-dates).
  const timestamp = allDay ? dateKey(startTime.date as string) : (startTime.instant as number);

  const participants: GoogleCalendarParticipant[] = [];
  const organizer = event.organizer ? party('organizer', event.organizer, ctx.accountKey) : null;
  if (organizer) participants.push(organizer);
  const creator = event.creator ? party('creator', event.creator, ctx.accountKey) : null;
  if (creator) participants.push(creator);
  for (const a of event.attendees ?? []) {
    const p = party('attendee', a, ctx.accountKey);
    if (p) participants.push(p);
  }

  // Counterparts for context: people other than the user, never rooms or calendars.
  const counterparts = participants
    .filter((p) => p.role !== 'creator' && !p.resource && !p.self && !isCalendarAddress(p.value))
    .map((p) => p.value);
  const context = classifyParticipants(
    counterparts,
    { account: ctx.accountKey, addresses: ctx.ownAddresses ?? [], personal: ctx.personalAddresses ?? [] },
    ctx.workDomains,
  );

  const video = event.conferenceData?.entryPoints?.find((e) => e.entryPointType === 'video' && e.uri);
  const conferenceUri = video?.uri ?? event.hangoutLink;
  const attachments: GoogleCalendarAttachment[] = (event.attachments ?? [])
    .filter((a) => typeof a.fileUrl === 'string' && a.fileUrl.length > 0)
    .map((a) => ({
      title: a.title ?? '',
      url: a.fileUrl as string,
      mimeType: a.mimeType ?? null,
      fileId: a.fileId ?? null,
    }));
  const description = event.description ?? '';
  const seriesId = event.recurringEventId ?? null;
  invalidResponse((seriesId === null) === (ctx.series === null));

  return {
    source: 'google-calendar',
    nativeKey: googleCalendarNativeKey(ctx.calendarId, event.id),
    calendarId: ctx.calendarId,
    eventId: event.id,
    calendar: ctx.calendar,
    context,
    title: event.summary ?? null,
    timestamp,
    body: description,
    // gstack-shortcut(dec-407c7ef5-d720-492f-9296-26e9f4a7c619): 8/10; a plain description with
    // only an inline tag is `text`, so the tag shows literally; the Apple path's line-wise
    // conversion is not in contentNormalization. Fix: a calendar-notes body format there.
    bodyFormat: calendarNotesFormat(description),
    bodyStatus: description.trim().length > 0 ? 'ok' : 'source-empty',
    ...(event.htmlLink?.startsWith('https://') ? { deepLink: accountLink(event.htmlLink, ctx.accountKey) } : {}),
    ...(event.etag ? { providerRevision: event.etag } : {}),
    icalUid: event.iCalUID ?? null,
    status: event.status === 'tentative' ? 'tentative' : 'confirmed',
    cancelledAt: null,
    eventType,
    seriesId,
    originalStart: event.originalStartTime?.dateTime ?? event.originalStartTime?.date ?? null,
    series: ctx.series,
    start: startTime,
    end: endTime,
    allDay,
    location: event.location ?? null,
    conference: conferenceUri
      ? { name: event.conferenceData?.conferenceSolution?.name ?? null, uri: conferenceUri }
      : null,
    transparency: event.transparency ?? null,
    visibility: event.visibility ?? null,
    attendeesOmitted: event.attendeesOmitted === true,
    createdAt: rfc3339(event.created),
    updatedAt: rfc3339(event.updated),
    participants,
    attachments,
  };
}

/**
 * The cancellation policy (design decision 4): an imported occurrence Google
 * reports cancelled keeps its stored details and gains the mark. `cancelledAt`
 * stays the first time Brief learned of it, so a repeated report changes nothing.
 */
export function cancelledPayload(
  stored: GoogleCalendarPayload,
  event: GcalEvent,
  learnedAt: number,
): GoogleCalendarPayload {
  invalidResponse(event.status === 'cancelled');
  const updatedAt = rfc3339(event.updated) ?? stored.updatedAt;
  return {
    ...stored,
    status: 'cancelled',
    cancelledAt: stored.status === 'cancelled' && stored.cancelledAt !== null ? stored.cancelledAt : learnedAt,
    updatedAt,
    ...(event.etag ? { providerRevision: event.etag } : {}),
  };
}
