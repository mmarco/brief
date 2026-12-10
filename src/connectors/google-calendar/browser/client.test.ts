import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { GoogleFixtureAccount } from '../../../shared/node/browser-session/testing/googleAppFixture';
import { GoogleCalendarError } from '../errors';
import {
  assertGoogleCalendarReadCall,
  createGoogleCalendarBrowserClient,
  GOOGLE_CALENDAR_READ_CALLS,
  isGoogleCalendarReadCall,
} from './client';
import { createCalendarWebFixture, type CalendarWebFixture } from './__fixtures__/calendarWeb';

const ME = 'me@example.com';
const WORK = 'me@work.example';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: CalendarWebFixture;
let accounts: GoogleFixtureAccount[];
let page: Page;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gcal-browser-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  accounts = [{ email: ME }];
  fixture = createCalendarWebFixture({ accounts: () => accounts });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

function client(account = ME, o: { observeTimeoutMs?: number } = {}) {
  return createGoogleCalendarBrowserClient(page, {
    origins: server.origins('google'),
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal: new AbortController().signal,
    account,
    ...o,
  });
}

const DAY = 86_400_000;

describe('Google Calendar browser client (D5, D7, D14)', () => {
  it('reads the primary calendar, the calendar list and a range of events from the account page', async () => {
    const c = client();
    expect(await c.primaryCalendar()).toEqual({ id: ME });
    const calendars = await c.listCalendars();
    expect(calendars.items.map((entry) => entry.id)).toEqual([ME]);
    expect(calendars.nextPageToken).toBeNull();
    const events = await c.listEvents(ME, { timeMin: Date.now() - 2 * DAY, timeMax: Date.now() + 2 * DAY });
    expect(events.items.map((event) => event.id).sort()).toEqual(['fixture-review', 'fixture-standup']);
    // The client's own calls: the app page, then GETs of the Calendar API with the page's session header.
    const api = server.origins('google').app.api;
    const own = fixture.calls().filter((call) => !call.includes('/$rpc/') && !call.startsWith('OPTIONS '));
    expect(own).toContain('GET /calendar/u/0/r');
    expect(own.filter((call) => call.startsWith('GET /calendar/v3/')).length).toBeGreaterThanOrEqual(3);
    for (const call of own) {
      const [method, path] = call.split(' ') as [string, string];
      expect(isGoogleCalendarReadCall(method, path, path.startsWith('/calendar/v3/') ? api : undefined)).toBe(true);
    }
  });

  it('opens the calendar of the second signed-in account through authuser', async () => {
    accounts = [{ email: ME }, { email: WORK }];
    const c = client(WORK);
    expect(await c.primaryCalendar()).toEqual({ id: WORK });
    const events = await c.listEvents(WORK, { timeMin: Date.now() - DAY, timeMax: Date.now() + DAY });
    expect(events.items.find((event) => event.id === 'fixture-standup')?.summary).toBe(`Standup ${WORK}`);
    expect(fixture.calls()).toContain('GET /calendar/u/1/r');
    expect(fixture.calls()).toContain(`GET /calendar/v3/calendars/${encodeURIComponent(WORK)}/events`);
  });

  it('refuses a call outside GOOGLE_CALENDAR_READ_CALLS', () => {
    expect(GOOGLE_CALENDAR_READ_CALLS.length).toBeGreaterThan(0);
    const api = 'https://clients6.google.com';
    const events = '/calendar/v3/calendars/me%40example.com/events';
    expect(() => assertGoogleCalendarReadCall('GET', '/calendar/r?authuser=me%40example.com')).not.toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', '/calendar/u/1/r')).not.toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', `${events}?singleEvents=true&pageToken=x`, api)).not.toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', '/calendar/v3/users/me/calendarList', api)).not.toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', `${events}/abc`, api)).not.toThrow();
    // Writes and other calls: any other method, a query key outside the list, or the API path on the app origin.
    expect(() => assertGoogleCalendarReadCall('POST', events, api)).toThrow();
    expect(() => assertGoogleCalendarReadCall('DELETE', `${events}/abc`, api)).toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', `${events}?sendUpdates=all`, api)).toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', `${events}/abc/instances`, api)).toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', events)).toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', '/calendar/r', api)).toThrow();
    expect(() => assertGoogleCalendarReadCall('GET', '/calendar/ical/me/basic.ics')).toThrow();
  });

  it('throws BrowserSignInNeededError when no account or another account is signed in', async () => {
    accounts = [];
    await expect(client().primaryCalendar()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    accounts = [{ email: WORK }];
    await expect(client(ME).primaryCalendar()).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('throws BrowserSignInNeededError when a data call is refused for authentication', async () => {
    const c = client();
    await c.primaryCalendar();
    accounts = [];
    await expect(c.listEvents(ME, { timeMin: 0, timeMax: Date.now() })).rejects.toBeInstanceOf(
      BrowserSignInNeededError,
    );
  });

  it('throws BrowserNeedsUpdateError for a malformed list, a malformed event or a changed page', async () => {
    fixture.setMalformed('calendars');
    await expect(client().listCalendars()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    fixture.setMalformed('events');
    await expect(client().listEvents(ME, { timeMin: 0, timeMax: Date.now() })).rejects.toBeInstanceOf(
      BrowserNeedsUpdateError,
    );
    fixture.setMalformed(null);
    fixture.setChangedPage(true);
    await expect(client(ME, { observeTimeoutMs: 1_500 }).listCalendars()).rejects.toBeInstanceOf(
      BrowserNeedsUpdateError,
    );
  });

  it('reports a calendar that is not found as refused', async () => {
    const error = await client()
      .listEvents('gone@group.calendar.google.com', { timeMin: 0, timeMax: Date.now() })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GoogleCalendarError);
    expect((error as GoogleCalendarError).code).toBe('google-calendar-calendar-refused');
  });

  // Value: protects=1 event, series or calendar that Google answers badly is a fault of that item and not a changed web
  // app (make-source-imports-resilient 5.2, D2); fails_when=an event of another form fails the page, or a 400 for 1
  // calendar or series stops the account; why_new=make-source-imports-resilient 5.2; seam=none
  it('gives an event of another form in the page’s bad list, and a 400 for 1 calendar or series as its own fault', async () => {
    fixture.changeEventForm('fixture-review');
    const range = { timeMin: Date.now() - 2 * DAY, timeMax: Date.now() + 2 * DAY };
    const page = await client().listEvents(ME, range);
    expect(page.items.map((event) => event.id)).toEqual(['fixture-standup']);
    expect(page.bad).toEqual([
      {
        id: 'fixture-review',
        day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        digest: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    ]);
    fixture.failCalendar(ME, 400);
    expect(
      await client()
        .listEvents(ME, range)
        .catch((e: unknown) => e),
    ).toMatchObject({
      code: 'google-calendar-calendar-unreadable',
    });
    fixture.heal();
    fixture.failSeries('weekly', 400);
    expect(
      await client()
        .getSeries(ME, 'weekly')
        .catch((e: unknown) => e),
    ).toMatchObject({
      code: 'google-calendar-series-unreadable',
    });
  });

  it('retries a server failure within its bound, then fails visibly', async () => {
    fixture.setFailure(503);
    const error = await client()
      .listCalendars()
      .catch((e: unknown) => e);
    expect((error as GoogleCalendarError).code).toBe('google-calendar-unavailable');
  });
});
