/**
 * Google Calendar acquisition through the account's signed-in Calendar page (add-browser-session-sources D5, D5a, D7,
 * D8, D14). It satisfies `GoogleCalendarSourceClient`, so the connector, the mapper and the repository do not change.
 *
 * The real web app (seen 2026-12-06) reads events through `sync.fetcheventrange`: that call gives series masters with
 * their rules and leaves the expansion to the page, and it gives no cancelled occurrence. So the client loads the app
 * for the account, observes 1 request of the app to its own Calendar service (`calendar-pa.clients6.google.com`)
 * with the session header that the page computed, and calls the Calendar API on `clients6.google.com` from inside the
 * page with the same session headers. The header values never leave the page.
 *
 * - Event ids are the ids of the expanded occurrences (`singleEvents`), so held records continue on the same stream
 *   (D9 step 3). Cancelled occurrences come with `showDeleted`, and `updatedMin` gives the changes.
 * - Read only: every request is checked against `GOOGLE_CALENDAR_READ_CALLS` before it starts. Each is a GET.
 * - A lost session throws `BrowserSignInNeededError`. A list or a range answer whose frame has another form throws
 *   `BrowserNeedsUpdateError`, so nothing of that page commits. An event of another form is given in the page's `bad`
 *   list, and the connector sets it aside (make-source-imports-resilient D2). A calendar or a series master that
 *   answers not-found or forbidden is `calendar-refused`; a first read that answers 400 is `calendar-unreadable` or
 *   `series-unreadable`. The connector sets that 1 calendar or series aside and keeps its records. Nothing here is
 *   evidence of deletion: the connector emits no delete.
 */
import { z } from 'zod';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../../../shared/node/browser-session/errors';
import type { InPageResponse } from '../../../shared/node/browser-session/observe';
import type { Pacer } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseItems, parseShape } from '../../../shared/node/browser-session/shape';
import {
  createWebAppSession,
  GOOGLE_ACCOUNT_CHIP,
  googleUserIndex,
  type WebAppErrors,
} from '../../../shared/node/browser-session/webApp';
import type { GoogleCalendarSourceClient, Page as ApiPage } from '../source-client';
import { GoogleCalendarError, type GoogleCalendarErrorCode } from '../errors';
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

/** One kind of request that Calendar acquisition may make. Nothing else is reachable. */
export interface GoogleCalendarReadCall {
  name: string;
  method: 'GET' | 'POST';
  /** `app`: the Calendar web app's origin. `api`: the APIs origin that takes the app's session header. */
  origin: 'app' | 'api';
  path: RegExp;
  /** The query keys the call may carry. */
  query: readonly string[];
}

/** The only calls the Google Calendar browser client makes. None of them changes an event or a calendar. */
export const GOOGLE_CALENDAR_READ_CALLS: readonly GoogleCalendarReadCall[] = Object.freeze([
  // The web app page, also as the account entry `/calendar/r?authuser=<address>`.
  { name: 'gcal.app', method: 'GET', origin: 'app', path: /^\/calendar\/(u\/\d{1,2}\/)?r$/, query: ['authuser'] },
  {
    name: 'gcal.calendars',
    method: 'GET',
    origin: 'api',
    path: /^\/calendar\/v3\/users\/me\/calendarList$/,
    query: ['maxResults', 'pageToken'],
  },
  {
    name: 'gcal.events',
    method: 'GET',
    origin: 'api',
    path: /^\/calendar\/v3\/calendars\/[^/]+\/events$/,
    query: ['singleEvents', 'showDeleted', 'maxResults', 'timeMin', 'timeMax', 'updatedMin', 'pageToken'],
  },
  {
    name: 'gcal.event',
    method: 'GET',
    origin: 'api',
    path: /^\/calendar\/v3\/calendars\/[^/]+\/events\/[^/]+$/,
    query: [],
  },
]);

/** `origin` is the APIs origin of a call that does not go to the app, as `webApp.ts` passes it. */
export function isGoogleCalendarReadCall(method: string, pathWithQuery: string, origin?: string): boolean {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://calendar.invalid');
  } catch {
    return false;
  }
  const target = origin === undefined ? 'app' : 'api';
  return GOOGLE_CALENDAR_READ_CALLS.some(
    (call) =>
      call.method === method.toUpperCase() &&
      call.origin === target &&
      call.path.test(url.pathname) &&
      [...url.searchParams.keys()].every((key) => call.query.includes(key)),
  );
}

export function assertGoogleCalendarReadCall(method: string, pathWithQuery: string, origin?: string): void {
  if (!isGoogleCalendarReadCall(method, pathWithQuery, origin)) throw new Error('google-calendar-call-not-allowed');
}

export interface GoogleCalendarBrowserClientOptions {
  origins: ProviderOriginSet;
  pacer: Pacer;
  signal: AbortSignal;
  /** The account's address. The client opens that account's calendar through Google's `authuser`. */
  account: string;
  /** How long to wait for the web app's first data call. Default 30 s. */
  observeTimeoutMs?: number;
}

/** The observed request's headers that an API read does not send. The session headers stay. */
const DROPPED_HEADERS = Object.freeze({ 'content-type': null, 'x-user-agent': null });
/** Items of 1 page of the range call; the API allows up to 2,500. */
export const GCAL_EVENTS_PAGE_SIZE = 250;

const listShape = z.object({
  items: z.array(z.unknown()).max(2_500).optional(),
  nextPageToken: z.string().min(1).max(4_096).optional(),
});

const ERRORS: WebAppErrors = {
  throttled: (status) => new GoogleCalendarError('google-calendar-rate-limited', status),
  unavailable: (status) => new GoogleCalendarError('google-calendar-unavailable', status),
};

/** 1 event of a range answer: the mapper's own form check. */
const eventShape = z.custom<GcalEvent>((value) => {
  try {
    validateEvent(value);
    return true;
  } catch (error) {
    if (error instanceof GoogleCalendarError) return false;
    throw error;
  }
});

/** The items of a page, each validated; a value of another form is a changed web app (D7). */
function validated<T>(items: readonly unknown[], validate: (value: unknown) => T, where: string): T[] {
  try {
    return items.map(validate);
  } catch (error) {
    if (error instanceof GoogleCalendarError) throw new BrowserNeedsUpdateError(where);
    throw error;
  }
}

export function createGoogleCalendarBrowserClient(
  page: Page,
  o: GoogleCalendarBrowserClientOptions,
): GoogleCalendarSourceClient {
  const api = o.origins.app.api;
  const service = o.origins.app.calendarApi;
  const app = createWebAppSession(page, {
    origin: o.origins.app.calendar,
    signInOrigin: o.origins.signIn,
    entry: `/calendar/r?authuser=${encodeURIComponent(o.account)}`,
    // A call of the app to its own Calendar service (`calendar-pa`), with the session header that the page computed.
    observe: {
      method: 'POST',
      urlIncludes: service ? `${new URL(service).host}/` : 'calendar-pa.clients6.google.com/',
      withHeader: 'authorization',
    },
    account: { address: o.account, ...GOOGLE_ACCOUNT_CHIP },
    pacer: o.pacer,
    signal: o.signal,
    ...(o.observeTimeoutMs ? { observeTimeoutMs: o.observeTimeoutMs } : {}),
    assertCall(method, pathWithQuery, origin) {
      if (origin !== undefined && origin !== api) throw new Error('google-calendar-call-not-allowed');
      assertGoogleCalendarReadCall(method, pathWithQuery, origin);
    },
    where: 'gcal.app',
  });

  /** A GET of the Calendar API with the session headers of the app's own request. */
  async function read(path: string, query: Record<string, string>): Promise<InPageResponse> {
    if (!api) throw new BrowserNeedsUpdateError('gcal.app');
    const opened = await app.open();
    // The app page of the account (`/calendar/u/<n>/r`): its request carries the account's session headers.
    if (googleUserIndex(opened.pathname) === null) throw new BrowserNeedsUpdateError('gcal.app');
    return app.call({ origin: api, path, method: 'GET', query, headers: DROPPED_HEADERS, dropBody: true }, ERRORS);
  }

  /**
   * A 4xx answer of a read: a calendar or series that Google refuses, a rejected page token, an expired range, a 400
   * for 1 calendar or series (`badRequest`), or a change.
   */
  function refused(
    response: InPageResponse,
    where: string,
    o2: { perCalendar: boolean; pageToken?: string; badRequest?: GoogleCalendarErrorCode },
  ): never {
    if (o2.perCalendar && (response.status === 404 || response.status === 403))
      throw new GoogleCalendarError('google-calendar-calendar-refused', response.status);
    if (response.status === 410) throw new GoogleCalendarError('google-calendar-sync-expired', 410);
    if (response.status === 400 && o2.pageToken !== undefined)
      throw new GoogleCalendarError('google-calendar-bad-page-token', 400);
    if (response.status === 400 && o2.badRequest !== undefined) throw new GoogleCalendarError(o2.badRequest, 400);
    throw new BrowserNeedsUpdateError(where);
  }

  async function listCalendars(pageToken?: string): Promise<ApiPage<GcalCalendarEntry>> {
    const response = await read('/calendar/v3/users/me/calendarList', {
      maxResults: '250',
      ...(pageToken ? { pageToken } : {}),
    });
    if (response.status !== 200)
      refused(response, 'gcal.calendars', { perCalendar: false, ...(pageToken ? { pageToken } : {}) });
    const list = parseShape(listShape, response.json, 'gcal.calendars');
    return {
      items: validated(list.items ?? [], validateCalendarListEntry, 'gcal.calendars'),
      nextPageToken: list.nextPageToken ?? null,
      serverTime: null,
    };
  }

  return {
    listCalendars,
    /** The calendar that the list marks primary. Its id is the account address, which the connector checks. */
    async primaryCalendar() {
      const seen = new Set<string>();
      let token: string | undefined;
      for (;;) {
        const page = await listCalendars(token);
        const primary = page.items.find((entry) => entry.primary === true);
        if (primary) return { id: primary.id };
        if (!page.nextPageToken || seen.has(page.nextPageToken)) throw new BrowserNeedsUpdateError('gcal.calendars');
        seen.add(page.nextPageToken);
        token = page.nextPageToken;
      }
    },
    async listEvents(calendarId, q): Promise<ApiPage<GcalEvent>> {
      // Expanded occurrences, cancelled ones included: the ids and the cancellations of the REST path (D9 step 3).
      const response = await read(`/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`, {
        singleEvents: 'true',
        showDeleted: 'true',
        maxResults: String(GCAL_EVENTS_PAGE_SIZE),
        timeMin: new Date(q.timeMin).toISOString(),
        timeMax: new Date(q.timeMax).toISOString(),
        ...(q.updatedMin !== undefined ? { updatedMin: new Date(q.updatedMin).toISOString() } : {}),
        ...(q.pageToken ? { pageToken: q.pageToken } : {}),
      });
      if (response.status !== 200)
        refused(response, 'gcal.events', {
          perCalendar: true,
          badRequest: 'google-calendar-calendar-unreadable',
          ...(q.pageToken ? { pageToken: q.pageToken } : {}),
        });
      // The frame first, then each event on its own: 1 event of another form does not fail the page (D2).
      const page = parseItems(
        { frame: listShape, items: (frame) => frame.items ?? [], item: eventShape, key: eventElementId },
        response.json,
        'gcal.events',
      );
      const raws = page.frame.items ?? [];
      return {
        items: page.items,
        nextPageToken: page.frame.nextPageToken ?? null,
        serverTime: null,
        bad: page.bad.map(({ index, key }) => ({
          id: key,
          day: eventStartDay(raws[index]),
          digest: eventDigest(raws[index]),
        })),
      };
    },
    async getSeries(calendarId, seriesId) {
      const response = await read(
        `/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(seriesId)}`,
        {},
      );
      if (response.status !== 200)
        refused(response, 'gcal.event', { perCalendar: true, badRequest: 'google-calendar-series-unreadable' });
      // A master of another form is a fault of that 1 series; many of them stop the account (D2).
      try {
        return validateSeries(response.json, seriesId);
      } catch (error) {
        if (error instanceof GoogleCalendarError) throw new GoogleCalendarError('google-calendar-series-unreadable');
        throw error;
      }
    },
  };
}
