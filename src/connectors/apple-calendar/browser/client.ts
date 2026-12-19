/**
 * Apple Calendar acquisition through the account's signed-in iCloud web app (add-browser-session-sources D5, D5a, D7,
 * D8, task 11.3). The client calls the Calendar app's own service from inside the app's page (`createIcloudSession`):
 * `ca/allcollections/` for the calendars, `ca/events/` for the occurrences of a date range, and
 * `ca/eventdetail/<calendar>/<guid>` for each occurrence's description, address and invitees. It asks for every date in
 * UTC (`usertz=UTC`), so an instant never depends on the Mac's zone.
 *
 * Read only: every request is checked against `ICLOUD_CALENDAR_CALLS` before it starts. A lost session throws
 * `BrowserSignInNeededError`; a range answer of another form throws `BrowserNeedsUpdateError`. An empty range is an
 * empty list: the walk's completion pass, not this client, decides what an empty read means.
 *
 * 1 occurrence that iCloud cannot give does not fail its range (make-source-imports-resilient 13.2): an occurrence of
 * another form in the range answer, a detail read that iCloud refuses or that gives no own event, and a detail read
 * that answers 5xx after the session's retries are set aside as 1 `event`. The details are read through the item
 * guard (`readEach`), which reads such an occurrence once more first. The run's tally stops the account when many
 * occurrences fail their form, and ends the run when 5 detail reads in a row get no answer.
 */
import { createHash } from 'node:crypto';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import { createIcloudSession, IcloudUnavailableError } from '../../../shared/node/browser-session/icloud';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import type { JsonValue } from '../../../source/contract';
import { canonical } from '../../../source/fingerprint';
import { SourceItemError, type SetAsideItem } from '../../../source/itemErrors';
import { ItemFaultTally, readEach } from '../../shared/itemGuard';
import type { RawCalendar, RawEvent, RawParticipant, RawRecurrenceRule } from '../rawEvent.js';
import { appleEventAsideKey, type IcloudCalendarReads } from '../source-client';
import {
  icloudCollectionsShape,
  icloudEventDetailFrame,
  icloudEventGuid,
  icloudEventShape,
  icloudEventsFrame,
  type IcloudEvent,
} from './shapes';
import type { z } from 'zod';
import type { icloudInviteeShape, icloudRecurrenceShape } from './shapes';

/** The Calendar calls that acquisition may make, by path prefix. None of them changes an event. */
export const ICLOUD_CALENDAR_CALLS: readonly string[] = Object.freeze([
  'GET /ca/allcollections/',
  'GET /ca/events/',
  'GET /ca/eventdetail/',
]);
const DAY = 86_400_000;
/** The codes of 1 occurrence (make-source-imports-resilient 13.2). */
const EVENT_UNREADABLE = 'apple-calendar-event-unreadable';
const EVENT_UNAVAILABLE = 'apple-calendar-event-unavailable';
/**
 * The item guard's own wait before it reads an occurrence again. Each call of the iCloud session already waits for the
 * account's pacer, so the retry stays inside the account's pace with no wait of its own.
 */
const GUARD_PACER: Pacer = { beforeRequest: async () => {}, throttled: () => {}, succeeded: () => {} };

/** The guid, the calendar and the start of a raw occurrence of another form, as far as it gives them. */
function rawFacts(raw: unknown): { guid: string | null; calendar: string | null; startMs: number | null } {
  const value = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const calendar = typeof value.pGuid === 'string' && value.pGuid.length > 0 ? value.pGuid : null;
  const date = value.startDate;
  const startMs =
    Array.isArray(date) && date.length >= 6 && date.every((n) => typeof n === 'number')
      ? icloudInstant(date as number[])
      : null;
  return { guid: icloudEventGuid(raw), calendar, startMs: Number.isFinite(startMs) ? startMs : null };
}

/** The set-aside key and calendar of a listed occurrence. */
function occurrenceAside(event: IcloudEvent): { kind: 'event'; key: string; containerKey: string } {
  return {
    kind: 'event',
    key: appleEventAsideKey(event.guid, isoDay(icloudInstant(event.startDate))),
    containerKey: event.pGuid,
  };
}

/**
 * The set-aside key of an occurrence of another form (review M5, S5). With its guid and start: the key of a listed
 * occurrence. With its guid and no usable start: the guid with no day, so that the completion pass still keeps its held
 * record. With no guid: a `page:` key from its calendar and a digest of the raw entry, which is the same at each run
 * for the same entry (a key from the range or the entry's place would change with each walk's slices).
 */
function badEventKey(raw: unknown, facts: ReturnType<typeof rawFacts>): string {
  if (facts.guid !== null) return appleEventAsideKey(facts.guid, facts.startMs !== null ? isoDay(facts.startMs) : null);
  const digest = createHash('sha256')
    .update(canonical(raw as JsonValue))
    .digest('hex')
    .slice(0, 16);
  return `page:${facts.calendar ?? ''}:${digest}`;
}

/** The occurrences in groups of 1 series (by the series id of the guid), in the order of their first occurrence. */
function bySeries<T extends { event: IcloudEvent }>(due: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const entry of due) {
    const id = entry.event.recurrence ? entry.event.guid.split('*')[0]! : entry.event.guid;
    const group = groups.get(id);
    if (group) group.push(entry);
    else groups.set(id, [entry]);
  }
  return [...groups.values()];
}

export interface IcloudCalendarClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  account: string;
  beforeRequest?: () => void;
}

const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
/** The instant of an iCloud date array in UTC: `[yyyymmdd, year, month, day, hour, minute, …]`. */
export function icloudInstant(date: readonly number[]): number {
  const [, year, month, day, hour, minute] = date;
  return Date.UTC(year!, month! - 1, day!, hour ?? 0, minute ?? 0);
}

/** iCloud's invitee status words as EKParticipantStatus numbers. */
const STATUS: Readonly<Record<string, number>> = {
  'NEEDS-ACTION': 1,
  ACCEPTED: 2,
  DECLINED: 3,
  TENTATIVE: 4,
  DELEGATED: 5,
  COMPLETED: 6,
  'IN-PROCESS': 7,
};
const FREQUENCY: Readonly<Record<string, number>> = { daily: 0, weekly: 1, monthly: 2, yearly: 3 };
const WEEKDAY: Readonly<Record<string, number>> = { SU: 1, MO: 2, TU: 3, WE: 4, TH: 5, FR: 6, SA: 7 };

function participantOf(invitee: z.infer<typeof icloudInviteeShape>): RawParticipant {
  const room = /^(ROOM|RESOURCE)$/i.test(invitee.cutype ?? '');
  return {
    name: invitee.commonName && !invitee.commonName.includes('@') ? invitee.commonName : '',
    url: invitee.email ? `mailto:${invitee.email}` : '',
    status: STATUS[(invitee.inviteeStatus ?? '').toUpperCase()] ?? 0,
    role: invitee.isOrganizer ? 3 : /OPT/i.test(invitee.role ?? '') ? 2 : 1,
    type: room ? 2 : 1,
    isCurrentUser: invitee.isMe === true,
  };
}

function ruleOf(rule: z.infer<typeof icloudRecurrenceShape>): RawRecurrenceRule | null {
  const frequency = FREQUENCY[(rule.freq ?? '').toLowerCase()];
  if (frequency === undefined) return null;
  return {
    frequency,
    interval: rule.interval && rule.interval > 0 ? rule.interval : 1,
    firstDayOfTheWeek: WEEKDAY[(rule.weekStart ?? '').toUpperCase()] ?? 0,
    daysOfTheWeek: (rule.byDay ?? []).flatMap((d) => {
      const m = /^(-?\d+)?([A-Z]{2})$/.exec(d.toUpperCase());
      const day = m ? WEEKDAY[m[2]!] : undefined;
      return day ? [{ dayOfTheWeek: day, weekNumber: m?.[1] ? Number(m[1]) : 0 }] : [];
    }),
    daysOfTheMonth: rule.byMonthDay ?? [],
    daysOfTheYear: [],
    weeksOfTheYear: [],
    monthsOfTheYear: rule.byMonth ?? [],
    setPositions: [],
    endCount: rule.count ?? null,
    endDateMs: rule.until ? icloudInstant(rule.until) : null,
  };
}

/** An iCloud occurrence and its details as the EventKit occurrence that the mapper reads. */
export function rawEventOf(
  event: IcloudEvent,
  detail: { event: IcloudEvent; invitees: Array<z.infer<typeof icloudInviteeShape>> } | null,
  calendar: RawCalendar,
  rules: ReadonlyMap<string, z.infer<typeof icloudRecurrenceShape>>,
): RawEvent {
  const full = detail?.event ?? event;
  const startMs = icloudInstant(event.startDate);
  const duration = (event as { duration?: unknown }).duration;
  const minutes = typeof duration === 'number' && duration >= 0 ? duration : null;
  const endMs = minutes !== null ? startMs + minutes * 60_000 : icloudInstant(event.endDate);
  const allDay = event.allDay === true;
  // An all-day event's dates: its first day and the day after its last, from its length in days.
  const days = Math.max(1, Math.round((endMs - startMs) / DAY));
  const startDay = allDay ? isoDay(startMs) : '';
  const endDay = allDay ? isoDay(startMs + days * DAY) : '';
  const invitees = detail?.invitees ?? [];
  const organizer = invitees.find((i) => i.isOrganizer) ?? null;
  const rule = event.recurrence ? rules.get(event.recurrence) : undefined;
  const mapped = rule ? ruleOf(rule) : null;
  return {
    // Every occurrence of a series shares the series id: the occurrence's own guid up to its date suffix.
    externalId: event.recurrence ? event.guid.split('*')[0]! : event.guid,
    eventIdentifier: event.guid,
    title: full.title ?? '',
    location: full.location ?? '',
    structuredLocationTitle: '',
    notes: full.description ?? '',
    url: full.url ?? '',
    timeZone: full.tz && /^[A-Za-z_]+\/[A-Za-z_\-/+0-9]+$|^UTC$/.test(full.tz) ? full.tz : '',
    startMs,
    endMs,
    allDay,
    startDay,
    endDay,
    isDetached: event.recurrenceException === true,
    hasRecurrenceRules: !!event.recurrence,
    status: 1,
    availability: event.transparent ? 1 : 0,
    calendarTitle: calendar.title,
    calendarIdentifier: calendar.identifier,
    calendarType: calendar.type,
    calendarSubscribed: calendar.subscribed,
    calendarImmutable: calendar.immutable,
    sourceTitle: 'iCloud',
    sourceIdentifier: calendar.accountIdentifier,
    sourceType: calendar.accountType,
    attendees: invitees.filter((i) => !i.isOrganizer).map(participantOf),
    organizer: organizer ? participantOf(organizer) : null,
    creationMs: full.createdDate ? icloudInstant(full.createdDate) : 0,
    lastModifiedMs: full.lastModifiedDate ? icloudInstant(full.lastModifiedDate) : 0,
    occurrenceStartMs: event.recurrence ? startMs : 0,
    recurrenceRules: mapped ? [mapped] : [],
  };
}

export function createIcloudCalendarBrowserClient(page: Page, o: IcloudCalendarClientOptions): IcloudCalendarReads {
  const session = createIcloudSession(page, {
    origins: o.origins,
    account: o.account,
    pacer: o.pacer,
    signal: o.signal,
    where: 'icloud.calendar',
    ...(o.beforeRequest ? { beforeRequest: o.beforeRequest } : {}),
    assertCall: (method, service, path) => {
      const allowed = ICLOUD_CALENDAR_CALLS.some((call) => `${method} ${path}`.startsWith(call));
      if (service !== 'calendar' || !allowed) throw new Error('icloud-calendar-call-not-allowed');
    },
  });
  const query = (startMs: number, endMs: number) => ({
    startDate: isoDay(startMs),
    // `endDate` is the range's last day.
    endDate: isoDay(Math.max(startMs, endMs - 1)),
    usertz: 'UTC',
    lang: 'en-US',
    clientVersion: '6.0',
  });
  let calendars: RawCalendar[] | null = null;
  let address = '';

  async function listCalendars(): Promise<RawCalendar[]> {
    address = (await session.open()).address;
    const now = Date.now();
    const response = await session.call('calendar', {
      method: 'GET',
      path: '/ca/allcollections/',
      query: { ...query(now, now + DAY), requestID: '1' },
    });
    if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.calendar.collections');
    const list = parseShape(icloudCollectionsShape, response.json, 'icloud.calendar.collections').Collection;
    calendars = list
      // Event calendars only: a reminders list is not a calendar.
      .filter((c) => !c.supportedType || /event/i.test(c.supportedType))
      .map((c) => ({
        identifier: c.guid,
        title: c.title ?? '',
        type: c.isPublished && c.objectType === 'subscribed' ? 3 : 1,
        immutable: c.readOnly === true,
        subscribed: c.objectType === 'subscribed',
        allowsModifications: c.readOnly !== true,
        accountIdentifier: address,
        accountTitle: 'iCloud',
        accountType: 2,
      }));
    return calendars;
  }

  return {
    async account() {
      return (await session.open()).address;
    },
    calendars: listCalendars,
    async eventsInRange(startMs, endMs, calendarIds, ro = {}) {
      const tally = ro.tally ?? new ItemFaultTally();
      const known = calendars ?? (await listCalendars());
      const response = await session.call('calendar', {
        method: 'GET',
        path: '/ca/events/',
        query: { ...query(startMs, endMs), requestID: '2' },
      });
      if (response.status !== 200) throw new BrowserNeedsUpdateError('icloud.calendar.events');
      // The frame of the answer first, then each occurrence on its own. A real empty slice names none of the lists
      // (real app re-run 2026-12-07), so an answer with no list reads as an empty slice. A changed answer of the same
      // form is not told apart: the walk's pass only marks, and keeps, an occurrence that it no longer finds.
      const {
        frame: answer,
        items: listed,
        bad: entries,
      } = parseItems(
        { frame: icloudEventsFrame, items: (frame) => frame.Event ?? [], item: icloudEventShape, key: icloudEventGuid },
        response.json,
        'icloud.calendar.events',
      );
      const rules = new Map((answer.Recurrence ?? []).map((r) => [r.guid, r]));
      const wanted = new Set(calendarIds);
      // The range call names every day that the occurrence touches: keep each occurrence in the 1 slice of its start.
      const inSlice = (start: number): boolean => start >= startMs && start < endMs;
      const bad = entries.flatMap((entry) => {
        const raw = (answer.Event ?? [])[entry.index];
        const facts = rawFacts(raw);
        if (facts.calendar !== null && !wanted.has(facts.calendar)) return [];
        if (facts.startMs !== null && !inSlice(facts.startMs)) return [];
        return [{ raw, facts }];
      });
      const due = listed.flatMap((event) => {
        const calendar = known.find((c) => c.identifier === event.pGuid);
        return calendar && wanted.has(calendar.identifier) && inSlice(icloudInstant(event.startDate))
          ? [{ event, calendar }]
          : [];
      });
      // Every occurrence of the range, good and bad, counts as 1 read before the bad ones count as failures, so the
      // quarter rule compares the bad occurrences with the whole range (review M1).
      tally.read('event', due.length + bad.length);
      const setAside: SetAsideItem[] = bad.map(({ raw, facts }) => {
        const key = badEventKey(raw, facts);
        tally.failed('event', EVENT_UNREADABLE, key);
        return {
          kind: 'event',
          key,
          ...(facts.calendar !== null ? { containerKey: facts.calendar } : {}),
          code: EVENT_UNREADABLE,
        };
      });
      tally.check();
      const unread: SetAsideItem[] = [];
      const events: RawEvent[] = [];
      // The occurrences of 1 series share 1 detail read: when the first one gets no answer after the guard's retry,
      // the others are set aside with it unread, and the series counts as 1 failure (review S3).
      for (const group of bySeries(due)) {
        const first = await readEach(group.slice(0, 1), ({ event, calendar }) => readOne(event, calendar), {
          tally,
          pacer: GUARD_PACER,
          signal: o.signal,
        });
        events.push(...first.results.map((result) => result.value));
        unread.push(...first.setAside);
        const rest = group.slice(1);
        if (first.setAside[0]?.code === EVENT_UNAVAILABLE) {
          for (const { event } of rest) unread.push({ ...occurrenceAside(event), code: EVENT_UNAVAILABLE });
          continue;
        }
        const others = await readEach(rest, ({ event, calendar }) => readOne(event, calendar), {
          tally,
          pacer: GUARD_PACER,
          signal: o.signal,
        });
        events.push(...others.results.map((result) => result.value));
        unread.push(...others.setAside);
      }
      return { events, setAside: [...setAside, ...unread] };

      /**
       * The details of 1 occurrence. A refusal, an answer of another form, or an answer with no own event is a fault of
       * that occurrence; so is a 5xx that outlasts the session's retries. Any other error ends the run.
       */
      async function readOne(event: IcloudEvent, calendar: RawCalendar): Promise<RawEvent> {
        const fault = (code: string) => {
          const { key, containerKey } = occurrenceAside(event);
          return new SourceItemError(code, 'event', key, containerKey);
        };
        let detail;
        try {
          detail = await session.call('calendar', {
            method: 'GET',
            path: `/ca/eventdetail/${encodeURIComponent(event.pGuid)}/${encodeURIComponent(event.guid)}`,
            query: { usertz: 'UTC', lang: 'en-US', clientVersion: '6.0', requestID: '3' },
          });
        } catch (error) {
          if (error instanceof IcloudUnavailableError && error.status !== null && error.status >= 500)
            throw fault(EVENT_UNAVAILABLE);
          throw error;
        }
        if (detail.status !== 200) throw fault(EVENT_UNREADABLE);
        let parsed;
        try {
          parsed = parseItems(
            { frame: icloudEventDetailFrame, items: (f) => f.Event, item: icloudEventShape, key: icloudEventGuid },
            detail.json,
            'icloud.calendar.detail',
          );
        } catch (error) {
          if (error instanceof BrowserNeedsUpdateError) throw fault(EVENT_UNREADABLE);
          throw error;
        }
        // The own event of the occurrence, chosen by its guid, else an event of its series. An own event of another
        // form, or no such event, would store the occurrence with no details.
        if (parsed.bad.some((entry) => entry.key === event.guid)) throw fault(EVENT_UNREADABLE);
        const series = event.guid.split('*')[0];
        const own =
          parsed.items.find((e) => e.guid === event.guid) ?? parsed.items.find((e) => e.guid.split('*')[0] === series);
        if (!own) throw fault(EVENT_UNREADABLE);
        for (const r of parsed.frame.Recurrence ?? []) rules.set(r.guid, r);
        return rawEventOf(event, { event: own, invitees: parsed.frame.Invitee ?? [] }, calendar, rules);
      }
    },
  };
}
