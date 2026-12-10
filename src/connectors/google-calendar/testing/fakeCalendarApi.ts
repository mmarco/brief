/**
 * TEST-ONLY in-memory Google Calendar source for unit tests: a
 * `GoogleCalendarSourceClient` that answers the four Calendar reads from the
 * options. Google Calendar has no dev or e2e fixture (user decision, design
 * decision 9): no production module may import this file, and a unit test
 * enforces it.
 *
 * Behaviour copied from the 2026-09-19 read-only probe
 * (docs/validation/google-calendar-source-storage.md): `timeMin`/`timeMax`
 * select by overlap, `updatedMin` combines with them and returns cancelled
 * entries, a too-old `updatedMin` answers 410 `updatedMinTooLongAgo`, and a
 * rejected page token answers 400 `invalid`. Tests expand recurring series
 * themselves, as Google does for `singleEvents=true`.
 *
 * Every read is recorded in `calls` as the Calendar API URL that asks for it,
 * with the query the Calendar API takes. An HTTP status becomes the
 * `GoogleCalendarError` that acquisition sees for it, and every success body
 * goes through the mapper's validators.
 */
import { GoogleCalendarError, invalidResponse } from '../errors';
import type { GoogleCalendarEventsQuery, GoogleCalendarSourceClient, Page } from '../source-client';
import {
  eventDigest,
  eventElementId,
  eventStartDay,
  validateCalendarListEntry,
  validateEvent,
  validateSeries,
  type GcalCalendarEntry,
  type GcalEvent,
} from '../source-mapper';

const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const EVENTS_PAGE_SIZE = 500;
const CALENDARS_PAGE_SIZE = 250;

export interface FakeCalendarApiOptions {
  account: string;
  calendars: GcalCalendarEntry[];
  /** Events per calendar id, as Google stores them now. Tests mutate these between runs. */
  events: Map<string, GcalEvent[]>;
  masters?: Map<string, { recurrence: string[]; updated?: string }>;
  now: () => number;
  /** How far back `updatedMin` may reach before 410; the probe saw a limit between 25 and 40 days. */
  updatedMinLimitMs?: number;
  /** Caps every page below the client's own page size, to force paging in tests. */
  pageSize?: number;
  /** Per-request override: return a reply to replace the normal answer. */
  intercept?: (url: URL) => { status: number; body?: unknown } | undefined;
}
export interface FakeCalendarApi {
  client: GoogleCalendarSourceClient;
  calls: URL[];
}

interface Reply {
  status: number;
  body: unknown;
}

function eventBounds(e: GcalEvent): [number, number] {
  const at = (t: GcalEvent['start']) => Date.parse(t?.dateTime ?? `${t?.date}T00:00:00Z`);
  const start = at(e.start);
  const end = e.end ? at(e.end) : start;
  return [start, Math.max(end, start + 1)];
}

const error = (status: number, reason: string): Reply => ({
  status,
  body: { error: { code: status, errors: [{ reason, domain: 'global' }] } },
});

/** The read of 1 calendar's events, of 1 series master, or of no calendar. */
type ReadTarget = 'events' | 'series' | null;

/** The error that acquisition sees for a failed read, as the Calendar API's HTTP statuses mean it. */
function failure(status: number, target: ReadTarget, pageToken: boolean): GoogleCalendarError {
  if (status === 410) return new GoogleCalendarError('google-calendar-sync-expired', status);
  if (status === 429) return new GoogleCalendarError('google-calendar-rate-limited', status);
  if (status >= 500) return new GoogleCalendarError('google-calendar-unavailable', status);
  if (target !== null && (status === 404 || status === 403))
    return new GoogleCalendarError('google-calendar-calendar-refused', status);
  if (status === 400 && pageToken) return new GoogleCalendarError('google-calendar-bad-page-token', status);
  // A 400 for 1 calendar or 1 series is a fault of that item (make-source-imports-resilient 5.2).
  if (status === 400 && target === 'events') return new GoogleCalendarError('google-calendar-calendar-unreadable', 400);
  if (status === 400 && target === 'series') return new GoogleCalendarError('google-calendar-series-unreadable', 400);
  return new GoogleCalendarError('google-calendar-invalid-response', status);
}

/**
 * A page of the answer. With `each`, each element is checked on its own, as the browser client does: an element of
 * another form goes to `bad` with its id and its start day (make-source-imports-resilient D2).
 */
function validPage<T>(body: unknown, serverTime: number, validate: (v: unknown) => T, each = false): Page<T> {
  invalidResponse(body !== null && typeof body === 'object' && !Array.isArray(body));
  const o = body as { items?: unknown; nextPageToken?: unknown };
  invalidResponse(o.items === undefined || Array.isArray(o.items));
  invalidResponse(o.nextPageToken === undefined || (typeof o.nextPageToken === 'string' && o.nextPageToken.length > 0));
  const raws = (o.items as unknown[] | undefined) ?? [];
  const items: T[] = [];
  const bad: Array<{ id: string | null; day: string | null; digest: string }> = [];
  for (const raw of raws) {
    if (!each) {
      items.push(validate(raw));
      continue;
    }
    try {
      items.push(validate(raw));
    } catch (error) {
      if (!(error instanceof GoogleCalendarError)) throw error;
      bad.push({ id: eventElementId(raw), day: eventStartDay(raw), digest: eventDigest(raw) });
    }
  }
  return {
    items,
    nextPageToken: (o.nextPageToken as string | undefined) ?? null,
    serverTime,
    ...(each ? { bad } : {}),
  };
}

export function fakeCalendarApi(opts: FakeCalendarApiOptions): FakeCalendarApi {
  const calls: URL[] = [];
  const limit = opts.updatedMinLimitMs ?? 30 * 86_400_000;

  const url = (path: string, query: Record<string, string | undefined>): URL => {
    const u = new URL(CALENDAR_API + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) u.searchParams.set(k, v);
    return u;
  };
  /** Record the read, answer it (or let `intercept` answer it), and return the success body or throw its error. */
  const read = (u: URL, target: ReadTarget, answer: () => Reply): unknown => {
    calls.push(u);
    const override = opts.intercept?.(u);
    const reply = override ? { status: override.status, body: override.body ?? {} } : answer();
    if (reply.status >= 200 && reply.status < 300) {
      invalidResponse(reply.body !== null);
      return reply.body;
    }
    throw failure(reply.status, target, u.searchParams.has('pageToken'));
  };
  const page = <T>(items: T[], u: URL, key: string): Reply => {
    const max = Math.min(Number(u.searchParams.get('maxResults')), opts.pageSize ?? Infinity);
    const token = u.searchParams.get('pageToken');
    let offset = 0;
    if (token !== null) {
      const m = /^fake:(\d+):(.*)$/.exec(token);
      if (!m || m[2] !== key) return error(400, 'invalid');
      offset = Number(m[1]);
    }
    const slice = items.slice(offset, offset + max);
    const next = offset + max < items.length ? `fake:${offset + max}:${key}` : undefined;
    return { status: 200, body: { items: slice, ...(next ? { nextPageToken: next } : {}) } };
  };

  const client: GoogleCalendarSourceClient = {
    async primaryCalendar() {
      const body = read(url('/calendars/primary', {}), null, () => ({ status: 200, body: { id: opts.account } }));
      invalidResponse(body !== null && typeof body === 'object' && typeof (body as { id?: unknown }).id === 'string');
      return { id: (body as { id: string }).id };
    },
    async listCalendars(pageToken?: string) {
      const u = url('/users/me/calendarList', {
        minAccessRole: 'reader',
        showHidden: 'false',
        maxResults: String(CALENDARS_PAGE_SIZE),
        pageToken,
      });
      const body = read(u, null, () => page(opts.calendars, u, 'list'));
      return validPage(body, opts.now(), validateCalendarListEntry);
    },
    async listEvents(calendarId: string, q: GoogleCalendarEventsQuery) {
      const timeMin = new Date(q.timeMin).toISOString();
      const timeMax = new Date(q.timeMax).toISOString();
      const updatedMin = q.updatedMin !== undefined ? new Date(q.updatedMin).toISOString() : undefined;
      const u = url(`/calendars/${encodeURIComponent(calendarId)}/events`, {
        singleEvents: 'true',
        showDeleted: 'true',
        timeMin,
        timeMax,
        updatedMin,
        maxResults: String(EVENTS_PAGE_SIZE),
        pageToken: q.pageToken,
      });
      const body = read(u, 'events', () => {
        const stored = opts.events.get(calendarId);
        if (!stored) return error(404, 'notFound');
        if (q.updatedMin !== undefined && q.updatedMin < opts.now() - limit) return error(410, 'updatedMinTooLongAgo');
        const items = stored.filter((e) => {
          const [start, end] = eventBounds(e);
          if (!(end > q.timeMin && start < q.timeMax)) return false;
          return q.updatedMin === undefined || Date.parse(e.updated ?? '1970-01-01T00:00:00Z') >= q.updatedMin;
        });
        return page(items, u, `${calendarId}|${timeMin}|${timeMax}|${updatedMin ?? ''}`);
      });
      return validPage(body, opts.now(), validateEvent, true);
    },
    async getSeries(calendarId: string, seriesId: string) {
      const u = url(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(seriesId)}`, {});
      const body = read(u, 'series', () => {
        const m = opts.masters?.get(seriesId);
        return m
          ? {
              status: 200,
              body: { id: seriesId, recurrence: m.recurrence, ...(m.updated ? { updated: m.updated } : {}) },
            }
          : error(404, 'notFound');
      });
      // A master of another form is a fault of that 1 series, as the browser client reports it.
      try {
        return validateSeries(body, seriesId);
      } catch (error) {
        if (error instanceof GoogleCalendarError) throw new GoogleCalendarError('google-calendar-series-unreadable');
        throw error;
      }
    },
  };
  return { client, calls };
}
