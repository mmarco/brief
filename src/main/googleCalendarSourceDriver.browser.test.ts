/**
 * The Google Calendar driver on the browser path (add-browser-session-sources task 6.1): the walk, the catch-up, the
 * cancellation policy and the calendar list through the browser client, on the fixture Calendar web app served in
 * Vitest. The web app answers from the test-only in-memory Calendar source, and the comparison scenario also runs the
 * driver on that source directly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { activateGoogleCalendar } from '../db/google/googleCalendarAccounts';
import { googleCalendarCalendars, storedGoogleCalendarOccurrence } from '../db/google/googleCalendar';
import { readSourceRecords } from '../db/source/sourceRecords';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { googleCalendarNativeKey } from '../source/contract';
import { attachBrowser, type AttachedBrowser, type Page } from '../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError } from '../shared/node/browser-session/errors';
import { createPacer } from '../shared/node/browser-session/pacing';
import { systemClock } from '../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../shared/node/browser-session/testing/fixturePageServer';
import { createGoogleCalendarBrowserClient } from '../connectors/google-calendar/browser/client';
import { GoogleCalendarError } from '../connectors/google-calendar/errors';
import {
  createCalendarWebFixture,
  type CalendarWebFixture,
} from '../connectors/google-calendar/browser/__fixtures__/calendarWeb';
import { fakeCalendarApi, type FakeCalendarApi } from '../connectors/google-calendar/testing/fakeCalendarApi';
import {
  FUTURE_WINDOW_MS,
  GOOGLE_CALENDAR_STREAM,
  PAST_WINDOW_MS,
  parseGoogleCalendarCheckpoint,
} from '../connectors/google-calendar/source-connector';
import type { GcalCalendarEntry, GcalEvent } from '../connectors/google-calendar/source-mapper';
import { runGoogleCalendarSource, type GoogleCalendarSourceClient } from './googleCalendarSourceDriver';

const ME = 'me@example.com';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 19, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const PRIMARY: GcalCalendarEntry = { id: ME, summary: ME, timeZone: 'UTC', accessRole: 'owner', primary: true };
const TEAM: GcalCalendarEntry = { id: 'team@group.calendar.google.com', summary: 'Team', accessRole: 'reader' };

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let web: CalendarWebFixture | null = null;
let api: FakeCalendarApi | null = null;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => web?.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gcal-driver-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

/** The Calendar API answer for one web-app read, from the in-memory source's client. */
async function answer(client: GoogleCalendarSourceClient, url: URL): Promise<{ status: number; body: unknown }> {
  const path = url.pathname.replace(/^\/calendar\/v3/, '');
  const q = (key: string) => url.searchParams.get(key) ?? undefined;
  const time = (key: string) => (url.searchParams.has(key) ? Date.parse(url.searchParams.get(key)!) : undefined);
  const page = <T>(p: { items: T[]; nextPageToken: string | null }) => ({
    items: p.items,
    ...(p.nextPageToken ? { nextPageToken: p.nextPageToken } : {}),
  });
  try {
    if (path === '/users/me/calendarList')
      return { status: 200, body: page(await client.listCalendars(q('pageToken'))) };
    if (path === '/calendars/primary') return { status: 200, body: await client.primaryCalendar() };
    const events = /^\/calendars\/([^/]+)\/events$/.exec(path);
    if (events) {
      const updatedMin = time('updatedMin');
      const pageToken = q('pageToken');
      const p = await client.listEvents(decodeURIComponent(events[1]!), {
        timeMin: time('timeMin') ?? 0,
        timeMax: time('timeMax') ?? Date.parse('2999-01-01T00:00:00Z'),
        ...(updatedMin !== undefined ? { updatedMin } : {}),
        ...(pageToken !== undefined ? { pageToken } : {}),
      });
      return { status: 200, body: page(p) };
    }
    const series = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(path);
    if (series) {
      const id = decodeURIComponent(series[2]!);
      const s = await client.getSeries(decodeURIComponent(series[1]!), id);
      return {
        status: 200,
        body: { id, recurrence: s.recurrence, ...(s.updatedAt !== null ? { updated: iso(s.updatedAt) } : {}) },
      };
    }
    return { status: 404, body: { error: { code: 404 } } };
  } catch (err) {
    if (!(err instanceof GoogleCalendarError) || err.status === null) throw err;
    return { status: err.status, body: { error: { code: err.status } } };
  }
}

/** One account on one path: `browser` reads through the fixture web app, `source` from the in-memory source directly. */
function harness(path: 'browser' | 'source', o: { calendars?: GcalCalendarEntry[]; pageSize?: number } = {}) {
  let clock = T0;
  const db = open(':memory:');
  const account = activateGoogleCalendar(db, ME);
  const events = new Map<string, GcalEvent[]>([[ME, []]]);
  const fake = fakeCalendarApi({
    account: ME,
    calendars: o.calendars ?? [PRIMARY],
    masters: new Map([['w', { recurrence: ['RRULE:FREQ=WEEKLY'] }]]),
    events,
    now: () => clock,
    ...(o.pageSize ? { pageSize: o.pageSize } : {}),
  });
  if (path === 'browser') {
    api = fake;
    web = createCalendarWebFixture({
      accounts: () => [{ email: ME }],
      api: (_account, url) => answer(fake.client, url),
    });
  }
  const ev = (id: string, startMs: number, extra: Partial<GcalEvent> = {}): GcalEvent => ({
    id,
    status: 'confirmed',
    etag: `"${id}"`,
    updated: iso(clock - DAY),
    summary: `Event ${id}`,
    start: { dateTime: iso(startMs) },
    end: { dateTime: iso(startMs + 3_600_000) },
    organizer: { email: ME, self: true },
    ...extra,
  });
  const pages: Page[] = [];
  const client = async (signal: AbortSignal): Promise<GoogleCalendarSourceClient> => {
    if (path === 'source') return fake.client;
    const page = (await browser.newPage()).page;
    pages.push(page);
    return createGoogleCalendarBrowserClient(page, {
      origins: server.origins('google'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal,
      account: ME,
    });
  };
  const run = async () => {
    const abort = new AbortController();
    try {
      return await runGoogleCalendarSource(db, await client(abort.signal), account, {
        workDomains: [],
        signal: abort.signal,
        now: () => clock,
      });
    } finally {
      for (const page of pages.splice(0)) await page.close().catch(() => undefined);
    }
  };
  const close = (): void => void db.close();
  return {
    db,
    account,
    events,
    ev,
    run,
    close,
    stored: (calendarId: string, id: string) => storedGoogleCalendarOccurrence(db, account.id, calendarId, id),
    record: (calendarId: string, id: string) =>
      readSourceRecords(db, account.id, [googleCalendarNativeKey(calendarId, id)]).get(
        googleCalendarNativeKey(calendarId, id),
      ),
    count: () => (db.prepare('SELECT count(*) n FROM google_calendar_events').get() as { n: number }).n,
    checkpoint: () => parseGoogleCalendarCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_CALENDAR_STREAM)),
    advance: (ms: number) => void (clock += ms),
    get clock() {
      return clock;
    },
  };
}
type Harness = ReturnType<typeof harness>;

const change = (h: Harness, calendarId: string, id: string, patch: Partial<GcalEvent>): void => {
  const list = h.events.get(calendarId)!;
  const i = list.findIndex((e) => e.id === id);
  list[i] = { ...list[i]!, ...patch, updated: iso(h.clock) };
};

/** The stored payloads of every occurrence, by native key. */
function payloads(db: Db): Record<string, unknown> {
  const rows = db.prepare('SELECT calendar_id, event_id FROM google_calendar_events ORDER BY 1, 2').all() as Array<{
    calendar_id: string;
    event_id: string;
  }>;
  const accountId = (
    db.prepare("SELECT id FROM source_accounts WHERE source='google-calendar'").get() as { id: string }
  ).id;
  return Object.fromEntries(
    rows.map((r) => [
      `${r.calendar_id}/${r.event_id}`,
      storedGoogleCalendarOccurrence(db, accountId, r.calendar_id, r.event_id),
    ]),
  );
}

describe('Google Calendar driver through the browser client (task 6.1)', () => {
  it('imports the same occurrences and payloads as the in-memory source read directly, with window edges and an endless series', async () => {
    const results: Array<Record<string, unknown>> = [];
    for (const path of ['source', 'browser'] as const) {
      const h = harness(path, { pageSize: 7 });
      try {
        const lower = T0 - PAST_WINDOW_MS,
          upper = T0 + FUTURE_WINDOW_MS;
        h.events.set(ME, [
          h.ev('before', lower - 2 * 3_600_000),
          h.ev('at-lower', lower),
          h.ev('last', upper - 3_600_000),
          h.ev('beyond', upper + 1),
          h.ev('meet', T0 + DAY, {
            attendees: [{ email: 'ana@example.org', responseStatus: 'accepted' }],
            location: 'Room 1',
          }),
          ...Array.from({ length: 60 }, (_, i) => h.ev(`w_${i}`, T0 + i * 7 * DAY, { recurringEventId: 'w' })),
        ]);
        await h.run();
        expect(h.stored(ME, 'before')).toBeUndefined();
        expect(h.stored(ME, 'beyond')).toBeUndefined();
        expect(h.stored(ME, 'at-lower')).toBeDefined();
        expect(h.checkpoint()).toMatchObject({ walkCompletedAt: T0, lastSuccessAt: T0 });
        results.push(payloads(h.db));
      } finally {
        h.close();
      }
    }
    expect(Object.keys(results[1]!).length).toBeGreaterThan(50);
    expect(results[1]).toEqual(results[0]);
    // Every request the browser path made was a read of the fixture app.
    expect(api!.calls.every((u) => !/insert|patch|update|delete|move|import/i.test(u.pathname))).toBe(true);
  });

  it('updates an edited occurrence in place and keeps a cancelled one, marked, with a stable cancelledAt', async () => {
    const h = harness('browser');
    try {
      h.events.set(ME, [h.ev('a', T0 + DAY), h.ev('b', T0 + 2 * DAY)]);
      await h.run();
      h.advance(3_600_000);
      const id = h.record(ME, 'a')!.id;
      change(h, ME, 'a', { summary: 'Moved' });
      change(h, ME, 'b', { status: 'cancelled' });
      await h.run();
      const learned = h.clock;
      expect(h.record(ME, 'a')).toMatchObject({ id, revision: 2 });
      expect(h.stored(ME, 'a')).toMatchObject({ title: 'Moved' });
      expect(h.stored(ME, 'b')).toMatchObject({ status: 'cancelled', cancelledAt: learned, title: 'Event b' });
      h.advance(3_600_000);
      await h.run();
      expect(h.stored(ME, 'b')!.cancelledAt).toBe(learned);
      // A cancellation of an occurrence Brief never imported stores nothing.
      h.events.get(ME)!.push({ id: 'ghost', status: 'cancelled', updated: iso(h.clock) });
      await h.run();
      expect(h.stored(ME, 'ghost')).toBeUndefined();
      expect(h.count()).toBe(2);
    } finally {
      h.close();
    }
  });

  it('deletes nothing when a later read is empty', async () => {
    const h = harness('browser');
    try {
      h.events.set(ME, [h.ev('a', T0 + DAY), h.ev('b', T0 + 2 * DAY)]);
      await h.run();
      h.events.set(ME, []);
      h.advance(45 * DAY); // Past the backend's change limit: the calendar walks again and reads nothing.
      await h.run();
      expect(h.count()).toBe(2);
      expect(h.stored(ME, 'a')).toMatchObject({ status: 'confirmed' });
      expect(h.stored(ME, 'b')).toMatchObject({ status: 'confirmed' });
      expect(h.record(ME, 'a')!.state).toBe('live');
    } finally {
      h.close();
    }
  });

  it('commits nothing of a malformed page and reports the changed web app', async () => {
    const h = harness('browser');
    try {
      h.events.set(ME, [h.ev('a', T0 + DAY)]);
      await h.run();
      const before = h.checkpoint();
      h.advance(3_600_000);
      change(h, ME, 'a', { summary: 'Changed' });
      web!.setMalformed('events');
      await expect(h.run()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(h.stored(ME, 'a')).toMatchObject({ title: 'Event a' });
      expect(h.checkpoint()!.calendars).toEqual(before!.calendars);
      expect(h.count()).toBe(1);
    } finally {
      h.close();
    }
  });

  it('reports one inaccessible calendar unavailable, sets it aside and keeps importing the others', async () => {
    const calendars = [PRIMARY, TEAM];
    const h = harness('browser', { calendars });
    try {
      h.events.set(TEAM.id, [h.ev('team', T0)]);
      h.events.get(ME)!.push(h.ev('mine', T0));
      await h.run();
      const broken: GcalCalendarEntry = { id: 'broken@group.calendar.google.com', summary: 'B', accessRole: 'reader' };
      calendars.push(broken);
      h.events.delete(TEAM.id); // The team calendar now answers not-found.
      h.advance(3_600_000);
      h.events.get(ME)!.push(h.ev('later', T0 + DAY, { updated: iso(h.clock) }));
      await h.run();
      expect(h.stored(ME, 'later')).toBeDefined();
      expect(h.stored(TEAM.id, 'team')).toBeDefined();
      const states = Object.fromEntries(
        googleCalendarCalendars(h.db, h.account.id).map((c) => [c.calendar_id, [c.state, c.error_code]]),
      );
      expect(states).toMatchObject({
        [TEAM.id]: ['unavailable', 'google-calendar-calendar-refused'],
        [broken.id]: ['unavailable', 'google-calendar-calendar-refused'],
        [ME]: ['listed', null],
      });
      // Each refused calendar is also a set-aside calendar, so the row counts it (make-source-imports-resilient D7).
      expect(
        h.db
          .prepare('SELECT item_key FROM source_set_aside_items WHERE account_id=? AND kind=? ORDER BY item_key')
          .pluck()
          .all(h.account.id, 'calendar'),
      ).toEqual([broken.id, TEAM.id].sort());
    } finally {
      h.close();
    }
  });
});
