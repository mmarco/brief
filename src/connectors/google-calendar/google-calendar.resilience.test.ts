/**
 * Google Calendar in the item resilience suite (make-source-imports-resilient 5.2, D7, D13). The real driver
 * (`runGoogleCalendarSource`), the real connector and the browser client read the fixture Calendar web app in a test
 * Chromium, and the real ingestion commits to a database in memory.
 *
 * The account has 2 calendars. The primary calendar holds 3 single events and 1 occurrence of the weekly series `w`.
 * The team calendar holds 1 event. The item faults touch the event `ev-bad` or the series `w`, and the container fault
 * touches the team calendar. Each fault loses 1 of the 5 occurrences.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateGoogleCalendar } from '../../db/google/googleCalendarAccounts';
import { storedGoogleCalendarOccurrence } from '../../db/google/googleCalendar';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceFault,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { runGoogleCalendarSource } from '../../main/googleCalendarSourceDriver';
import { googleCalendarNativeKey } from '../../source/payloads/google-calendar';
import { createGoogleCalendarBrowserClient } from './browser/client';
import {
  createCalendarWebFixture,
  type CalendarWebApi,
  type CalendarWebFixture,
} from './browser/__fixtures__/calendarWeb';
import { GOOGLE_CALENDAR_STREAM, parseGoogleCalendarCheckpoint } from './source-connector';

const ME = 'fixture-user@gmail.com';
const TEAM = 'team@group.calendar.google.com';
const DAY = 86_400_000;
const HOUR = 3_600_000;
/** The occurrences of the account when nothing fails. */
const HELD = 5;

const browser = useBrowserFixture();

interface FixtureEvent {
  id: string;
  calendarId: string;
  start: number;
  seriesId?: string;
  summary: string;
  /** The time of the last change, when it is after the first run. */
  updated?: string;
}

/** The calendars, the events and the series masters of the account, with `now` as the time of the first run. */
function calendarData(now: number, o: { series?: number; changed?: number }) {
  const events: FixtureEvent[] = [
    { id: 'ev-a', calendarId: ME, start: now + DAY + 9 * HOUR, summary: 'A' },
    { id: 'ev-b', calendarId: ME, start: now + 2 * DAY + 9 * HOUR, summary: 'B' },
    { id: 'ev-bad', calendarId: ME, start: now + 3 * DAY + 9 * HOUR, summary: 'Bad' },
    { id: 'w_1', calendarId: ME, start: now + 4 * DAY + 9 * HOUR, seriesId: 'w', summary: 'Weekly' },
    { id: 'team-a', calendarId: TEAM, start: now + DAY + 11 * HOUR, summary: 'Team' },
  ];
  const masters = new Set(['w']);
  for (let n = 0; n < (o.series ?? 0); n++) {
    masters.add(`s${n}`);
    events.push({ id: `s${n}_1`, calendarId: ME, start: now + (5 + n) * DAY, seriesId: `s${n}`, summary: `S${n}` });
  }
  for (let n = 0; n < (o.changed ?? 0); n++)
    events.push({ id: `ev-changed-${n}`, calendarId: ME, start: now + (5 + n) * DAY + HOUR, summary: `C${n}` });
  return { events, masters, updated: new Date(now - DAY).toISOString() };
}

/** The Calendar backend of the fixture account: the calendar list, the events of a range and the series masters. */
function calendarApi(data: ReturnType<typeof calendarData>): CalendarWebApi {
  return async (account, url) => {
    if (account !== ME) return { status: 404, body: { error: { code: 404 } } };
    const path = decodeURIComponent(url.pathname.replace(/^\/calendar\/v3/, ''));
    if (path === '/users/me/calendarList')
      return {
        status: 200,
        body: {
          items: [
            { id: ME, summary: ME, timeZone: 'UTC', accessRole: 'owner', primary: true },
            { id: TEAM, summary: 'Team', timeZone: 'UTC', accessRole: 'reader' },
          ],
        },
      };
    const master = /^\/calendars\/([^/]+)\/events\/([^/]+)$/.exec(path);
    if (master)
      return data.masters.has(master[2]!)
        ? { status: 200, body: { id: master[2], recurrence: ['RRULE:FREQ=WEEKLY;COUNT=1'], updated: data.updated } }
        : { status: 404, body: { error: { code: 404 } } };
    const range = /^\/calendars\/([^/]+)\/events$/.exec(path);
    if (!range || (range[1] !== ME && range[1] !== TEAM)) return { status: 404, body: { error: { code: 404 } } };
    const min = Date.parse(url.searchParams.get('timeMin') ?? '1970-01-01T00:00:00Z');
    const max = Date.parse(url.searchParams.get('timeMax') ?? '2999-01-01T00:00:00Z');
    const updatedMin = Date.parse(url.searchParams.get('updatedMin') ?? '1970-01-01T00:00:00Z');
    const items = data.events
      .filter(
        (e) =>
          e.calendarId === range[1] &&
          e.start < max &&
          e.start + HOUR > min &&
          Date.parse(e.updated ?? data.updated) >= updatedMin,
      )
      .map((e) => ({
        id: e.id,
        status: 'confirmed',
        etag: `"${e.id}:${e.updated ?? data.updated}"`,
        updated: e.updated ?? data.updated,
        summary: e.summary,
        start: { dateTime: new Date(e.start).toISOString() },
        end: { dateTime: new Date(e.start + HOUR).toISOString() },
        organizer: { email: ME, self: true },
        ...(e.seriesId ? { recurringEventId: e.seriesId } : {}),
      }));
    return { status: 200, body: { items } };
  };
}

type CalendarSetup = ResilienceSetup & { fixture: CalendarWebFixture; data: ReturnType<typeof calendarData> };

/**
 * 1 Google Calendar account on the fixture pages. `fault` applies the fixture faults. `series` adds that many more
 * series with 1 occurrence each, and `changed` that many more single events.
 */
async function calendarSetup(
  clock: ResilienceClock,
  fault: (fixture: CalendarWebFixture) => void = () => undefined,
  o: { series?: number; changed?: number } = {},
): Promise<CalendarSetup> {
  const data = calendarData(clock.now(), o);
  const fixture = createCalendarWebFixture({ accounts: () => [{ email: ME }], api: calendarApi(data) });
  fault(fixture);
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateGoogleCalendar(db, ME);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'google-calendar' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    data,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runGoogleCalendarSource(
            db,
            createGoogleCalendarBrowserClient(page, {
              origins: browser.origins('google'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: ME,
            }),
            account,
            { workDomains: [], signal, now: clock.now },
          ),
        browserAccount,
      ),
    heal: () => fixture.heal(),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    expected: { stored: HELD - 1, kind: 'event', containerKind: 'calendar' },
  };
}

/** The fixture fault of each fault of the suite. */
function applyFault(fixture: CalendarWebFixture, fault: ResilienceFault): void {
  if (fault === 'bad-item') fixture.changeEventForm('ev-bad');
  else if (fault === 'dead-item' || fault === 'item-returns') fixture.failSeries('w', 503);
  else if (fault === 'dead-container') fixture.failCalendar(TEAM, 404);
  else fixture.setMalformed('events');
}

sourceItemResilienceSuite({
  source: 'google-calendar',
  containers: true,
  optional: {
    // The series master answers 503 for ever: the due read of the series by id sets it aside again.
    'item-still-fails': {
      async setup(clock) {
        const s = await calendarSetup(clock, (f) => f.failSeries('w', 503));
        return { ...s, expected: { ...s.expected, kind: 'series' } };
      },
    },
    'held-refresh-fails': {
      async setup(clock) {
        const s = await calendarSetup(clock);
        return {
          ...s,
          // The held occurrence changes, so the catch-up reads it again, and its series master answers 503.
          refreshFails: () => {
            const occurrence = s.data.events.find((e) => e.id === 'w_1')!;
            Object.assign(occurrence, {
              summary: 'Weekly, moved',
              updated: new Date(clock.now() + HOUR).toISOString(),
            });
            s.fixture.failSeries('w', 503);
            return googleCalendarNativeKey(ME, 'w_1');
          },
          expected: { ...s.expected, stored: HELD, kind: 'series' },
        };
      },
    },
  },
  async setup(fault, clock) {
    const s = await calendarSetup(clock, (fixture) => applyFault(fixture, fault));
    // A series that never answers is set aside as 1 series. A range answer of another form stores nothing.
    if (fault === 'dead-item' || fault === 'item-returns') return { ...s, expected: { ...s.expected, kind: 'series' } };
    if (fault === 'bad-page') return { ...s, expected: { ...s.expected, stored: 0 } };
    return s;
  },
});

const setAsideRows = (s: ResilienceSetup): Array<{ kind: string; code: string }> =>
  s.db
    .prepare('SELECT kind, reason_code AS code FROM source_set_aside_items WHERE account_id=? ORDER BY kind, item_key')
    .all(s.accountId) as Array<{ kind: string; code: string }>;
const liveRecords = (s: ResilienceSetup): number =>
  s.db
    .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
    .pluck()
    .get(s.accountId) as number;
const checkpoint = (s: ResilienceSetup) =>
  parseGoogleCalendarCheckpoint(sourceCheckpoint(s.db, s.accountId, GOOGLE_CALENDAR_STREAM));

describe('Google Calendar item faults (make-source-imports-resilient 5.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };

  it('stores every occurrence of the window when nothing fails', async () => {
    const s = await calendarSetup(clock);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(liveRecords(s)).toBe(HELD);
      expect(setAsideRows(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it.each([
    [
      'an event of another form',
      (f: CalendarWebFixture) => f.changeEventForm('ev-bad'),
      'event',
      'google-calendar-event-unreadable',
    ],
    [
      'an event whose times the mapper refuses',
      (f: CalendarWebFixture) => f.breakEventTimes('ev-bad'),
      'event',
      'google-calendar-event-unreadable',
    ],
    [
      'a series master that answers 503 for ever',
      (f: CalendarWebFixture) => f.failSeries('w', 503),
      'series',
      'google-calendar-series-unavailable',
    ],
    [
      'a series master that answers 400',
      (f: CalendarWebFixture) => f.failSeries('w', 400),
      'series',
      'google-calendar-series-unreadable',
    ],
    [
      'a calendar that answers 404',
      (f: CalendarWebFixture) => f.failCalendar(TEAM, 404),
      'calendar',
      'google-calendar-calendar-refused',
    ],
    [
      'a calendar that answers 400 with no page token',
      (f: CalendarWebFixture) => f.failCalendar(TEAM, 400),
      'calendar',
      'google-calendar-calendar-unreadable',
    ],
  ] as const)('sets aside 1 %s, completes the walk and stores the others', async (_name, fault, kind, code) => {
    const s = await calendarSetup(clock, fault);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([{ kind, code }]);
      expect(liveRecords(s)).toBe(HELD - 1);
      expect(checkpoint(s)).toMatchObject({ walkCompletedAt: clock.now(), lastSuccessAt: clock.now() });
    } finally {
      s.close?.();
    }
  });

  it('keeps a held occurrence of a series that is set aside as it is, and stores no new state for it', async () => {
    let time = clock.now();
    const later: ResilienceClock = { now: () => time };
    const s = await calendarSetup(later);
    try {
      await s.run();
      const before = storedGoogleCalendarOccurrence(s.db, s.accountId, ME, 'w_1');
      expect(before?.series).toEqual({
        state: 'fetched',
        recurrence: ['RRULE:FREQ=WEEKLY;COUNT=1'],
        updatedAt: expect.any(Number),
      });
      // The occurrence changed, so the catch-up reads it again, and its series master does not answer.
      time += DAY;
      const occurrence = s.data.events.find((e) => e.id === 'w_1')!;
      Object.assign(occurrence, { summary: 'Weekly, moved', updated: new Date(time).toISOString() });
      s.fixture.failSeries('w', 503);
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(setAsideRows(s)).toEqual([{ kind: 'series', code: 'google-calendar-series-unavailable' }]);
      expect(storedGoogleCalendarOccurrence(s.db, s.accountId, ME, 'w_1')).toEqual(before);
    } finally {
      s.close?.();
    }
  });

  it('ends the run as a Google Calendar outage after 5 dead series in a row, and sets none aside', async () => {
    const s = await calendarSetup(
      clock,
      (f) => {
        for (let n = 0; n < 6; n++) f.failSeries(`s${n}`, 503);
      },
      { series: 6 },
    );
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'google-calendar-unavailable' });
      expect(setAsideRows(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most events of a run have another form, and sets none aside', async () => {
    // 5 of the 8 events of the primary calendar have another form.
    const s = await calendarSetup(
      clock,
      (f) => {
        for (let n = 0; n < 4; n++) f.changeEventForm(`ev-changed-${n}`);
        f.changeEventForm('ev-bad');
      },
      { changed: 4 },
    );
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(setAsideRows(s)).toEqual([]);
      expect(liveRecords(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });
});
