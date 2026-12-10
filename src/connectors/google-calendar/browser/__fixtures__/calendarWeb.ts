/**
 * The fixture Google Calendar web app (add-browser-session-sources D10, task 6.1), on the fixture page server's
 * `calendar.google.localhost` host. The frame (account selection, app page, session header) is
 * `createGoogleAppFixture` in its `session` form, which reproduces the real app as seen on 2026-12-06:
 *
 * - `GET /calendar/r?authuser=<address>` opens the account's app page `/calendar/u/<n>/r`.
 * - The app page calls its own Calendar service (`calendarApi`, the real `calendar-pa.clients6.google.com`) with a
 *   session header that only the page knows, and `x-goog-authuser: <n>`.
 * - The APIs host (`api`, the real `clients6.google.com`) answers the Calendar API v3 reads under `/calendar/v3/`
 *   only with that session header: the calendar list, the events of a range (`singleEvents`, `showDeleted`,
 *   `updatedMin`, `pageToken`) and one event.
 *
 * The answers come from a Calendar backend that a test gives (`api`), or from a small calendar in memory for each
 * account. No call changes an event.
 *
 * The fault hooks (make-source-imports-resilient 5.1) change the answers of the backend for 1 event, 1 series or 1
 * calendar, as the real app can: an event of another form, an event whose times the mapper refuses, a series master
 * or a calendar that answers an error status for ever. `heal` ends them. `setMalformed('events')` gives a range answer
 * of another form.
 */
import type { FixtureReply } from '../../../../shared/node/browser-session/testing/fixturePageServer';
import {
  createGoogleAppFixture,
  fixtureJson,
  type GoogleAppFixture,
  type GoogleFixtureAccount,
} from '../../../../shared/node/browser-session/testing/googleAppFixture';

/** A Calendar backend: the answer of a Calendar API v3 read for an account. */
export type CalendarWebApi = (account: string, url: URL) => Promise<{ status: number; body: unknown }>;

export type CalendarWebMalformed = 'calendars' | 'events' | null;

export interface CalendarWebFixture extends GoogleAppFixture {
  /** `calendars`: the calendar list has another form. `events`: the frame of every range answer has another form. */
  setMalformed(kind: CalendarWebMalformed): void;
  /** Every range answer gives the event `eventId` with a status that Calendar does not have: its form check fails. */
  changeEventForm(eventId: string): void;
  /** Every range answer gives the event `eventId` with an all-day start and a timed end: the mapper refuses it. */
  breakEventTimes(eventId: string): void;
  /** The read of the series master `seriesId` answers `status` (a 5xx or 400) for ever. */
  failSeries(seriesId: string, status: number): void;
  /** Every range read of the calendar `calendarId` answers `status` (404, 403 or 400) for ever. */
  failCalendar(calendarId: string, status: number): void;
  /** Ends the faults of every event, series and calendar. */
  heal(): void;
}

const API = 'https://www.googleapis.com/calendar/v3';

/** A small calendar for each account: its primary calendar with 2 events today. */
export function memoryCalendarApi(now: () => number = Date.now): CalendarWebApi {
  return async (account, url) => {
    const path = decodeURIComponent(url.pathname.replace(/^\/calendar\/v3/, ''));
    if (path === '/users/me/calendarList')
      return {
        status: 200,
        body: { items: [{ id: account, summary: account, timeZone: 'UTC', accessRole: 'owner', primary: true }] },
      };
    const events = /^\/calendars\/([^/]+)\/events$/.exec(path);
    if (!events || events[1] !== account) return { status: 404, body: { error: { code: 404 } } };
    const day = Math.floor(now() / 86_400_000) * 86_400_000;
    const event = (id: string, hour: number, summary: string) => ({
      id,
      status: 'confirmed',
      etag: `"${id}"`,
      updated: new Date(day).toISOString(),
      summary,
      start: { dateTime: new Date(day + hour * 3_600_000).toISOString() },
      end: { dateTime: new Date(day + (hour + 1) * 3_600_000).toISOString() },
      organizer: { email: account, self: true },
    });
    const min = Date.parse(url.searchParams.get('timeMin') ?? '1970-01-01T00:00:00Z');
    const max = Date.parse(url.searchParams.get('timeMax') ?? '2999-01-01T00:00:00Z');
    const updatedMin = url.searchParams.get('updatedMin');
    const items = [event('fixture-standup', 9, `Standup ${account}`), event('fixture-review', 15, 'Review')].filter(
      (e) =>
        Date.parse(e.start.dateTime) < max &&
        Date.parse(e.end.dateTime) > min &&
        (updatedMin === null || Date.parse(e.updated) >= Date.parse(updatedMin)),
    );
    return { status: 200, body: { items } };
  };
}

export function createCalendarWebFixture(o: {
  accounts: () => readonly GoogleFixtureAccount[];
  api?: CalendarWebApi;
}): CalendarWebFixture {
  const api = o.api ?? memoryCalendarApi();
  let malformed: CalendarWebMalformed = null;
  const changedEvents = new Set<string>();
  const brokenTimes = new Set<string>();
  const failedSeries = new Map<string, number>();
  const failedCalendars = new Map<string, number>();

  /** An event of a range answer with the fault of its id, if any. */
  function faulty(event: unknown): unknown {
    if (event === null || typeof event !== 'object') return event;
    const id = (event as { id?: unknown }).id;
    if (typeof id !== 'string') return event;
    if (changedEvents.has(id)) return { ...event, status: 'changed' };
    if (brokenTimes.has(id)) {
      const day = new Date(Date.parse(String((event as { start?: { dateTime?: string } }).start?.dateTime)));
      return { ...event, start: { date: day.toISOString().slice(0, 10) } };
    }
    return event;
  }

  async function read(account: GoogleFixtureAccount, path: string, query: URLSearchParams): Promise<FixtureReply> {
    if (malformed === 'calendars' && path.endsWith('/calendarList')) return fixtureJson({ items: 'changed' });
    if (malformed === 'events' && path.endsWith('/events')) return fixtureJson({ items: 'changed' });
    const target = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/]+))?$/.exec(path);
    const calendarId = target ? decodeURIComponent(target[1]!) : null;
    const eventId = target?.[2] !== undefined ? decodeURIComponent(target[2]) : null;
    const status =
      eventId !== null ? failedSeries.get(eventId) : calendarId !== null ? failedCalendars.get(calendarId) : undefined;
    if (status !== undefined) return fixtureJson({ error: { code: status } }, status);
    const url = new URL(`${API}${path.replace(/^\/calendar\/v3/, '')}`);
    for (const [key, value] of query) url.searchParams.set(key, value);
    const answer = await api(account.email.toLowerCase(), url);
    const body = answer.body as { items?: unknown } | null | undefined;
    if (calendarId !== null && eventId === null && answer.status === 200 && Array.isArray(body?.items))
      return fixtureJson({ ...body, items: body.items.map(faulty) }, answer.status);
    return fixtureJson(answer.body ?? {}, answer.status);
  }

  const frame = createGoogleAppFixture({
    app: 'calendar',
    title: 'Google Calendar',
    base: '/calendar',
    landing: 'r',
    entryPaths: ['/calendar/r'],
    accounts: o.accounts,
    first: { kind: 'calendars', body: {} },
    data: () => fixtureJson({ error: 'not found' }, 404),
    session: {
      observedApp: 'calendarApi',
      observedPath: '/$rpc/google.internal.calendar.v1.CalendarService/GetUserEligibility',
      apiPrefix: '/calendar/v3/',
      api: read,
    },
  });
  return {
    ...frame,
    setMalformed: (kind) => void (malformed = kind),
    changeEventForm: (eventId) => void changedEvents.add(eventId),
    breakEventTimes: (eventId) => void brokenTimes.add(eventId),
    failSeries: (seriesId, status) => void failedSeries.set(seriesId, status),
    failCalendar: (calendarId, status) => void failedCalendars.set(calendarId, status),
    heal: () => {
      changedEvents.clear();
      brokenTimes.clear();
      failedSeries.clear();
      failedCalendars.clear();
    },
  };
}
