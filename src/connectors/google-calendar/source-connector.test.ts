/**
 * The Google Calendar walk and catch-up (tasks 5.3 and 5.4), through the real
 * driver into an in-memory database, against the test-only in-memory source.
 */
import { describe, expect, it } from 'vitest';
import { withAuthenticatedRead } from '../../shared/node/authenticatedRead.js';
import { open, type Db } from '../../db';
import { activateGoogleCalendar } from '../../db/google/googleCalendarAccounts';
import { googleCalendarCalendars, storedGoogleCalendarOccurrence } from '../../db/google/googleCalendar';
import { readSourceRecords } from '../../db/source/sourceRecords';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { googleCalendarNativeKey, type SourceEnvelope } from '../../source/contract';
import { fakeCalendarApi, type FakeCalendarApiOptions } from './testing/fakeCalendarApi';
import { runGoogleCalendarSource } from '../../main/googleCalendarSourceDriver';
import {
  eventAsideKey,
  FUTURE_WINDOW_MS,
  GOOGLE_CALENDAR_STREAM,
  MAX_CALENDARS,
  PAST_WINDOW_MS,
  parseGoogleCalendarCheckpoint,
  seriesAsideKey,
} from './source-connector';
import { SET_ASIDE_MAX_WAIT_MS } from '../../db/source/sourceSetAside';
import { accountImporting } from '../../db/source/accountImporting';
import type { GcalCalendarEntry, GcalEvent } from './source-mapper';
import { withRunActivity } from '../../shared/node/runActivity';
import type { ImportProgressNote } from '../../shared/web/importProgress';

const ME = 'me@example.com';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 8, 19, 12);
const iso = (ms: number) => new Date(ms).toISOString();
const PRIMARY: GcalCalendarEntry = { id: ME, summary: ME, timeZone: 'UTC', accessRole: 'owner', primary: true };
const TEAM: GcalCalendarEntry = {
  id: 'team@group.calendar.google.com',
  summary: 'Team',
  timeZone: 'UTC',
  accessRole: 'reader',
};

function harness(over: Partial<Omit<FakeCalendarApiOptions, 'now'>> = {}) {
  let clock = T0;
  const db = open(':memory:');
  const account = activateGoogleCalendar(db, ME);
  const events = over.events ?? new Map<string, GcalEvent[]>([[ME, []]]);
  const api = fakeCalendarApi({
    account: ME,
    calendars: [PRIMARY],
    masters: new Map(),
    ...over,
    events,
    now: () => clock,
  });
  const envelopes: SourceEnvelope[] = [];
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
  const run = (opts: { stopAfter?: number; maxCommittedPages?: number } = {}) => {
    const abort = new AbortController();
    let accepted = 0;
    return runGoogleCalendarSource(db, api.client, account, {
      workDomains: [],
      signal: abort.signal,
      now: () => clock,
      ...(opts.maxCommittedPages !== undefined ? { maxCommittedPages: opts.maxCommittedPages } : {}),
      afterAccept: async (e) => {
        envelopes.push(e);
        if (opts.stopAfter !== undefined && ++accepted >= opts.stopAfter) abort.abort();
      },
    });
  };
  const stored = (calendarId: string, id: string) => storedGoogleCalendarOccurrence(db, account.id, calendarId, id);
  const record = (calendarId: string, id: string) =>
    readSourceRecords(db, account.id, [googleCalendarNativeKey(calendarId, id)]).get(
      googleCalendarNativeKey(calendarId, id),
    );
  const count = () => (db.prepare('SELECT count(*) n FROM google_calendar_events').get() as { n: number }).n;
  const checkpoint = () => parseGoogleCalendarCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_CALENDAR_STREAM));
  return {
    db,
    account,
    api,
    events,
    envelopes,
    ev,
    run,
    stored,
    record,
    count,
    checkpoint,
    advance: (ms: number) => {
      clock += ms;
    },
    get clock() {
      return clock;
    },
  };
}

it('reports only a primary calendar read for the expected account', async () => {
  const reads: number[] = [];
  const own = harness();
  try {
    await withAuthenticatedRead(
      (at) => reads.push(at),
      () => own.run(),
    );
    expect(reads).toHaveLength(1);
  } finally {
    own.db.close();
  }
  const other = harness({ account: 'other@example.com' });
  try {
    await expect(
      withAuthenticatedRead(
        (at) => reads.push(at),
        () => other.run(),
      ),
    ).rejects.toThrow('google-calendar-account-mismatch');
    expect(reads).toHaveLength(1);
  } finally {
    other.db.close();
  }
});
const close = (db: Db) => db.close();
/** The set-aside items of the account, by kind and key. */
const setAside = (h: ReturnType<typeof harness>): Array<{ kind: string; key: string; code: string }> =>
  h.db
    .prepare(
      'SELECT kind, item_key AS key, reason_code AS code FROM source_set_aside_items WHERE account_id=? ORDER BY kind, item_key',
    )
    .all(h.account.id) as Array<{ kind: string; key: string; code: string }>;

describe('first walk', () => {
  it('imports only occurrences starting inside [now - 730 d, now + 365 d), and an endless series up to the future edge', async () => {
    const h2 = harness({ masters: new Map([['w', { recurrence: ['RRULE:FREQ=WEEKLY'] }]]), pageSize: 7 });
    const lower = T0 - PAST_WINDOW_MS,
      upper = T0 + FUTURE_WINDOW_MS;
    const weekly = Array.from({ length: 70 }, (_, i) => h2.ev(`w_${i}`, T0 + i * 7 * DAY, { recurringEventId: 'w' }));
    h2.events.set(ME, [
      h2.ev('before', lower - 2 * 3_600_000),
      h2.ev('at-lower', lower),
      h2.ev('last', upper - 3_600_000),
      h2.ev('beyond', upper + 1),
      ...weekly,
    ]);
    try {
      await h2.run();
      expect(h2.stored(ME, 'before')).toBeUndefined();
      expect(h2.stored(ME, 'at-lower')).toBeDefined();
      expect(h2.stored(ME, 'last')).toBeDefined();
      expect(h2.stored(ME, 'beyond')).toBeUndefined();
      const imported = weekly.filter((_, i) => T0 + i * 7 * DAY < upper).length;
      expect(
        (h2.db.prepare("SELECT count(*) n FROM google_calendar_events WHERE series_id='w'").get() as { n: number }).n,
      ).toBe(imported);
      expect(h2.db.prepare('SELECT recurrence_json FROM google_calendar_series').all()).toEqual([
        { recurrence_json: '["RRULE:FREQ=WEEKLY"]' },
      ]);
      // Paging: every page committed once, no duplicates, and the run ended on a terminal envelope.
      const last = h2.envelopes.at(-1)!;
      expect(last.type === 'batch' && last.terminal).toBe(true);
      expect(h2.checkpoint()).toMatchObject({ lower, walkCompletedAt: T0, lastSuccessAt: T0 });
      expect(h2.checkpoint()!.calendars[0]).toMatchObject({
        phase: 'synced',
        coveredUpper: upper,
        syncPoint: Math.floor(T0 / 1000) * 1000,
      });
    } finally {
      close(h2.db);
    }
  });

  it('never emits a delete mutation', async () => {
    const h = harness();
    try {
      h.events.set(ME, [h.ev('a', T0), h.ev('b', T0 + DAY)]);
      await h.run();
      h.events.set(ME, []);
      h.advance(DAY);
      await h.run();
      expect(h.envelopes.flatMap((e) => (e.type === 'batch' ? e.mutations : [])).some((m) => m.type === 'delete')).toBe(
        false,
      );
      expect(h.count()).toBe(2);
    } finally {
      close(h.db);
    }
  });

  it('resumes an interrupted walk from its committed page without duplicates, and records success only at the end', async () => {
    const h = harness({ pageSize: 2 });
    try {
      h.events.set(
        ME,
        Array.from({ length: 9 }, (_, i) => h.ev(`e${i}`, T0 + i * DAY)),
      );
      await expect(h.run({ stopAfter: 3 })).rejects.toThrow();
      const partial = h.count();
      expect(partial).toBeGreaterThan(0);
      expect(partial).toBeLessThan(9);
      expect(h.checkpoint()!.lastSuccessAt).toBeNull();
      expect(h.checkpoint()!.calendars[0]!.phase).toBe('walk');
      await h.run();
      expect(h.count()).toBe(9);
      for (let i = 0; i < 9; i++) expect(h.record(ME, `e${i}`)!.revision).toBe(1);
      expect(h.checkpoint()!.lastSuccessAt).toBe(T0);
    } finally {
      close(h.db);
    }
  });

  it('fails visibly on a repeated page token, and restarts a calendar whose saved token Google rejects', async () => {
    const stalled = harness({
      pageSize: 1,
      intercept: (u) =>
        u.pathname.endsWith('/events') ? { status: 200, body: { items: [], nextPageToken: 'same' } } : undefined,
    });
    try {
      await expect(stalled.run()).rejects.toMatchObject({ code: 'google-calendar-page-stalled' });
    } finally {
      close(stalled.db);
    }
    let rejectOnce = true;
    const h = harness({
      pageSize: 2,
      intercept: (u) => {
        if (u.searchParams.get('pageToken') && rejectOnce) {
          rejectOnce = false;
          return { status: 400, body: { error: { code: 400, errors: [{ reason: 'invalid' }] } } };
        }
        return undefined;
      },
    });
    try {
      h.events.set(
        ME,
        Array.from({ length: 5 }, (_, i) => h.ev(`e${i}`, T0 + i * DAY)),
      );
      await h.run();
      expect(h.count()).toBe(5);
      for (let i = 0; i < 5; i++) expect(h.record(ME, `e${i}`)!.revision).toBe(1);
    } finally {
      close(h.db);
    }
  });

  it('gives up after two restarts when Google keeps rejecting page tokens', async () => {
    const h = harness({
      pageSize: 1,
      intercept: (u) =>
        u.searchParams.get('pageToken')
          ? { status: 400, body: { error: { code: 400, errors: [{ reason: 'invalid' }] } } }
          : undefined,
    });
    try {
      h.events.set(ME, [h.ev('a', T0), h.ev('b', T0 + DAY)]);
      await expect(h.run()).rejects.toMatchObject({ code: 'google-calendar-bad-page-token' });
      expect(h.api.calls.filter((u) => u.searchParams.get('pageToken')).length).toBe(3);
      expect(h.checkpoint()!.lastSuccessAt).toBeNull();
    } finally {
      close(h.db);
    }
  });

  it('refuses more than the calendar cap rather than truncating', async () => {
    const many = Array.from({ length: MAX_CALENDARS + 1 }, (_, i) => ({
      id: `c${i}@group.calendar.google.com`,
      summary: `c${i}`,
      accessRole: 'reader',
    }));
    const h = harness({ calendars: many });
    try {
      await expect(h.run()).rejects.toMatchObject({ code: 'google-calendar-too-many-calendars' });
      expect(h.count()).toBe(0);
    } finally {
      close(h.db);
    }
  });

  it('refuses a credential that belongs to another account', async () => {
    const h = harness();
    try {
      const other = fakeCalendarApi({
        account: 'other@example.com',
        calendars: [PRIMARY],
        events: h.events,
        now: () => T0,
      });
      await expect(
        runGoogleCalendarSource(h.db, other.client, h.account, {
          workDomains: [],
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow('google-calendar-account-mismatch');
    } finally {
      close(h.db);
    }
  });
});

describe('catch-up and cancellation', () => {
  async function synced(extra: (h: ReturnType<typeof harness>) => void = () => undefined) {
    const h = harness();
    h.events.set(ME, [h.ev('a', T0 + DAY), h.ev('b', T0 + 2 * DAY)]);
    extra(h);
    await h.run();
    h.advance(3_600_000);
    return h;
  }
  const change = (h: ReturnType<typeof harness>, id: string, patch: Partial<GcalEvent>) => {
    const list = h.events.get(ME)!;
    const i = list.findIndex((e) => e.id === id);
    list[i] = { ...list[i]!, ...patch, updated: iso(h.clock) };
  };

  it('updates an edited occurrence in place, including a move within the window', async () => {
    const h = await synced();
    try {
      const id = h.record(ME, 'a')!.id;
      change(h, 'a', {
        summary: 'Moved',
        start: { dateTime: iso(T0 + 10 * DAY) },
        end: { dateTime: iso(T0 + 10 * DAY + 3_600_000) },
      });
      await h.run();
      expect(h.record(ME, 'a')).toMatchObject({ id, revision: 2 });
      expect(h.stored(ME, 'a')).toMatchObject({ title: 'Moved', timestamp: T0 + 10 * DAY });
      // The change query was bounded by the window and asked from before the last sync point.
      const changes = h.api.calls.filter((u) => u.searchParams.has('updatedMin')).at(-1)!;
      expect(Date.parse(changes.searchParams.get('updatedMin')!)).toBeLessThan(Math.floor(T0 / 1000) * 1000);
    } finally {
      close(h.db);
    }
  });

  it('keeps the last imported state of an occurrence moved outside the window', async () => {
    const h = await synced();
    try {
      change(h, 'b', {
        start: { dateTime: iso(T0 + 2 * FUTURE_WINDOW_MS) },
        end: { dateTime: iso(T0 + 2 * FUTURE_WINDOW_MS + 3_600_000) },
      });
      await h.run();
      expect(h.record(ME, 'b')!.revision).toBe(1);
      expect(h.stored(ME, 'b')!.timestamp).toBe(T0 + 2 * DAY);
    } finally {
      close(h.db);
    }
  });

  it('keeps a cancelled imported occurrence, marked, with a stable cancelledAt, and clears the mark when reinstated', async () => {
    const h = await synced();
    try {
      change(h, 'a', { status: 'cancelled' });
      await h.run();
      const learned = h.clock;
      expect(h.stored(ME, 'a')).toMatchObject({ status: 'cancelled', cancelledAt: learned, title: 'Event a' });
      h.advance(3_600_000);
      await h.run(); // The overlap re-reports the cancellation: nothing changes.
      expect(h.record(ME, 'a')!.revision).toBe(2);
      expect(h.stored(ME, 'a')!.cancelledAt).toBe(learned);
      change(h, 'a', { status: 'confirmed' });
      await h.run();
      expect(h.stored(ME, 'a')).toMatchObject({ status: 'confirmed', cancelledAt: null });
    } finally {
      close(h.db);
    }
  });

  it('never stores a cancelled occurrence Brief did not import, in the walk or a catch-up', async () => {
    const h = await synced((x) => x.events.get(ME)!.push(x.ev('walk-ghost', T0 + 3 * DAY, { status: 'cancelled' })));
    try {
      h.events.get(ME)!.push({ id: 'ghost', status: 'cancelled', updated: iso(h.clock) });
      await h.run();
      expect(h.stored(ME, 'walk-ghost')).toBeUndefined();
      expect(h.stored(ME, 'ghost')).toBeUndefined();
      expect(h.count()).toBe(2);
    } finally {
      close(h.db);
    }
  });

  it('picks up changes made while the first walk was paging', async () => {
    const h = harness({ pageSize: 1 });
    try {
      h.events.set(ME, [h.ev('a', T0 + DAY), h.ev('b', T0 + 2 * DAY)]);
      await expect(h.run({ stopAfter: 2 })).rejects.toThrow();
      h.advance(60_000);
      change(h, 'a', { summary: 'Edited during the walk' });
      await h.run(); // Finishes the walk; 'a' was already imported with its old title.
      h.advance(60_000);
      await h.run(); // The catch-up asks for changes since before the walk began.
      expect(h.stored(ME, 'a')!.title).toBe('Edited during the walk');
    } finally {
      close(h.db);
    }
  });

  it('imports the occurrences the moving future edge reaches, without duplicating the rest', async () => {
    const h = harness();
    try {
      const weekly = Array.from({ length: 70 }, (_, i) => h.ev(`w_${i}`, T0 + i * 7 * DAY, { recurringEventId: 'w' }));
      h.events.set(ME, weekly);
      await h.run();
      const before = h.count();
      h.advance(28 * DAY);
      await h.run();
      const expected = weekly.filter((_, i) => T0 + i * 7 * DAY < h.clock + FUTURE_WINDOW_MS).length;
      expect(h.count()).toBe(expected);
      expect(h.count()).toBeGreaterThan(before);
      for (const e of weekly.slice(0, 5)) expect(h.record(ME, e.id)!.revision).toBe(1);
    } finally {
      close(h.db);
    }
  });

  it('re-walks after an expired change query without deleting or cancelling anything unseen', async () => {
    const h = await synced();
    try {
      h.events.set(ME, [h.events.get(ME)![0]!]); // 'b' no longer reported, with no cancellation.
      h.advance(45 * DAY); // Past the fake's 30-day updatedMin limit.
      await h.run();
      expect(h.api.calls.some((u) => u.searchParams.has('updatedMin'))).toBe(true);
      expect(h.stored(ME, 'b')).toMatchObject({ status: 'confirmed' });
      expect(h.checkpoint()!.calendars[0]).toMatchObject({ phase: 'synced' });
      expect(h.checkpoint()!.lastSuccessAt).toBe(h.clock);
    } finally {
      close(h.db);
    }
  });

  it('stops at once when the account is disabled mid-run', async () => {
    const h = harness({ pageSize: 1 });
    try {
      h.events.set(ME, [h.ev('a', T0), h.ev('b', T0 + DAY), h.ev('c', T0 + 2 * DAY)]);
      let n = 0;
      await expect(
        runGoogleCalendarSource(h.db, h.api.client, h.account, {
          workDomains: [],
          signal: new AbortController().signal,
          now: () => T0,
          afterAccept: async () => {
            if (++n === 2) setSourceEnabled(h.db, h.account.id, false);
          },
        }),
      ).rejects.toThrow();
      expect(h.count()).toBeLessThan(3);
    } finally {
      close(h.db);
    }
  });
});

describe('calendar list', () => {
  it('walks a new calendar, marks a removed one unlisted and keeps its occurrences, and marks an unavailable one', async () => {
    const calendars = [PRIMARY, TEAM];
    const h = harness({
      calendars,
      events: new Map([
        [ME, []],
        [TEAM.id, []],
      ]),
    });
    try {
      h.events.get(ME)!.push(h.ev('mine', T0));
      h.events.get(TEAM.id)!.push(h.ev('team', T0));
      await h.run();
      const extra: GcalCalendarEntry = { id: 'new@group.calendar.google.com', summary: 'New', accessRole: 'reader' };
      const broken: GcalCalendarEntry = {
        id: 'broken@group.calendar.google.com',
        summary: 'Broken',
        accessRole: 'reader',
      };
      calendars.splice(1, 1, extra, broken); // TEAM leaves the list.
      h.events.set(extra.id, [h.ev('fresh', T0 + DAY)]);
      h.advance(3_600_000);
      await h.run();
      expect(h.stored(extra.id, 'fresh')).toBeDefined();
      expect(h.stored(TEAM.id, 'team')).toBeDefined();
      const states = Object.fromEntries(
        googleCalendarCalendars(h.db, h.account.id).map((c) => [c.calendar_id, [c.state, c.error_code]]),
      );
      expect(states).toMatchObject({
        [TEAM.id]: ['unlisted', null],
        [broken.id]: ['unavailable', 'google-calendar-calendar-refused'],
        [extra.id]: ['listed', null],
      });
      const cp = h.checkpoint()!;
      expect(cp.calendars.find((c) => c.id === TEAM.id)).toMatchObject({ listing: 'unlisted' });
      expect(cp.calendars.find((c) => c.id === broken.id)).toMatchObject({ phase: 'walk' });
      // A refused calendar is set aside, and it counts as visited: the run records its success
      // (make-source-imports-resilient D7).
      expect(cp.lastSuccessAt).toBe(T0 + 3_600_000);
    } finally {
      close(h.db);
    }
  });
});

describe('scheduled page budget', () => {
  it('yields after one committed page, counts that page, and resumes without re-publishing', async () => {
    const h = harness({ pageSize: 2 });
    h.events.set(
      ME,
      Array.from({ length: 6 }, (_, i) => h.ev(`b${i}`, T0 + i * DAY)),
    );
    try {
      const upserts = (from: number) =>
        h.envelopes
          .slice(from)
          .reduce((n, e) => n + (e.type === 'batch' ? e.mutations.filter((m) => m.type === 'upsert').length : 0), 0);
      const slices: Array<{ yielded: boolean; counted: number; seen: number }> = [];
      for (let i = 0; i < 20; i++) {
        const from = h.envelopes.length;
        const result = await h.run({ maxCommittedPages: 1 });
        slices.push({ yielded: result.yielded === true, counted: result.contentSeen, seen: upserts(from) });
        if (!result.yielded) break;
      }
      expect(slices[0]?.yielded).toBe(true);
      expect(slices.at(-1)?.yielded).toBe(false);
      for (const slice of slices) expect(slice.counted).toBe(slice.seen);
      expect(slices.some((slice) => slice.yielded && slice.counted > 0)).toBe(true);
      expect(h.count()).toBe(6);
      expect(h.db.prepare('SELECT max(revision) r FROM source_records WHERE account_id=?').get(h.account.id)).toEqual({
        r: 1,
      });
      // A steady-state catch-up with nothing new reaches its terminal page within the budget.
      h.advance(DAY);
      expect((await h.run({ maxCommittedPages: 1 })).yielded).toBeFalsy();
    } finally {
      close(h.db);
    }
  });
});

// Value: protects=the accepted refusal of an impossible Google all-day date (user decision 2026-10-23): Brief stores no
// guessed date, and occurrences already held stay readable. The refusal is now of that 1 event, which is set aside
// (make-source-imports-resilient 5.2); fails_when=a guessed date is stored, held rows are dropped, or the page fails;
// why_new=complete-uat-ws07 task 3.2 (the whole-page failure is a WS-01 finding)
describe('unusable source time', () => {
  it('sets aside the event holding an impossible all-day date, commits the page and keeps held occurrences', async () => {
    const h = harness();
    try {
      h.events.set(ME, [h.ev('good', T0 + DAY)]);
      await h.run();
      expect(h.stored(ME, 'good')).toBeDefined();
      h.advance(DAY);
      h.events.set(ME, [
        h.ev('good', T0 + DAY),
        h.ev('impossible', T0 + 2 * DAY, {
          start: { date: '2026-02-30' },
          end: { date: '2026-03-02' },
          updated: iso(h.clock),
        }),
      ]);
      await h.run();
      expect(h.stored(ME, 'impossible')).toBeUndefined();
      expect(h.stored(ME, 'good')).toBeDefined();
      expect(setAside(h)).toEqual([
        { kind: 'event', key: eventAsideKey(ME, 'impossible', '2026-02-30'), code: 'google-calendar-event-unreadable' },
      ]);
    } finally {
      close(h.db);
    }
  });
});

// Value: protects=Settings shows Calendar's listing step and done-of-total calendars from the list it committed (show-import-progress D5); fails_when=the walk stops noting the listing, the total, or a calendar's finish; why_new=no progress was noted; seam=none (withRunActivity)
describe('import progress', () => {
  it('notes listing, then calendars done of the committed total, and no span', async () => {
    const h = harness({
      calendars: [PRIMARY, TEAM],
      events: new Map([
        [ME, []],
        [TEAM.id, []],
      ]),
    });
    const notes: ImportProgressNote[] = [];
    await withRunActivity(
      (note) => {
        if (note) notes.push(note);
      },
      () => h.run(),
    );
    expect(notes[0]).toMatchObject({ accountId: h.account.id, step: 'listing', read: { noun: 'events', count: 0 } });
    const listed = notes.find((n) => n.listed);
    expect(listed).toMatchObject({ listed: { noun: 'calendars', total: 2 }, of: { done: 0, total: 2 } });
    expect(notes.filter((n) => n.of).map((n) => n.of)).toEqual([
      { done: 0, total: 2 },
      { done: 1, total: 2 },
      { done: 2, total: 2 },
    ]);
    expect(notes.some((n) => n.span)).toBe(false);
    close(h.db);
  });
});

// Value: protects=each set-aside item of Calendar is read again by its own unit and leaves the list when it passes,
// and a set-aside calendar does not hold the first import open for ever (make-source-imports-resilient 5.3, D6, D7);
// fails_when=a healed item stays set aside, its occurrences are never stored, or the walk never completes;
// why_new=make-source-imports-resilient 5.3; seam=none
describe('set-aside items (make-source-imports-resilient 5.3)', () => {
  const pastWait = SET_ASIDE_MAX_WAIT_MS + 1;

  it('reads a due series again by id, stores its occurrences and takes it off the list', async () => {
    let dead = true;
    const h = harness({
      masters: new Map([['w', { recurrence: ['RRULE:FREQ=WEEKLY'] }]]),
      intercept: (u) => (dead && u.pathname.endsWith('/events/w') ? { status: 503 } : undefined),
    });
    try {
      h.events.set(ME, [h.ev('a', T0 + DAY), h.ev('w_1', T0 + 2 * DAY, { recurringEventId: 'w' })]);
      await h.run();
      expect(setAside(h)).toEqual([
        { kind: 'series', key: seriesAsideKey(ME, 'w'), code: 'google-calendar-series-unavailable' },
      ]);
      expect(h.stored(ME, 'w_1')).toBeUndefined();
      dead = false;
      h.advance(pastWait);
      await h.run();
      expect(h.stored(ME, 'w_1')).toMatchObject({ seriesId: 'w', series: { state: 'fetched' } });
      expect(setAside(h)).toEqual([]);
    } finally {
      close(h.db);
    }
  });

  it('reads a due event again by a read of its day, stores it and takes it off the list', async () => {
    const h = harness();
    try {
      const odd = h.ev('odd', T0 + 3 * DAY);
      h.events.set(ME, [h.ev('a', T0 + DAY), { ...odd, status: 'changed' } as unknown as GcalEvent]);
      await h.run();
      const day = new Date(T0 + 3 * DAY).toISOString().slice(0, 10);
      expect(setAside(h)).toEqual([
        { kind: 'event', key: eventAsideKey(ME, 'odd', day), code: 'google-calendar-event-unreadable' },
      ]);
      // Google gives the event in its usual form again. It did not change, so only the read of its day finds it.
      h.events.set(ME, [h.ev('a', T0 + DAY), odd]);
      h.advance(pastWait);
      await h.run();
      expect(h.stored(ME, 'odd')).toMatchObject({ eventId: 'odd' });
      expect(setAside(h)).toEqual([]);
      const days = h.api.calls.filter(
        (u) => u.searchParams.get('timeMax') === new Date(Date.parse(day) + 2 * DAY).toISOString(),
      );
      expect(days).toHaveLength(1);
    } finally {
      close(h.db);
    }
  });

  it('reads a due calendar again from its next page, and a calendar that waits is not read', async () => {
    const h = harness({ calendars: [PRIMARY, TEAM] });
    try {
      h.events.get(ME)!.push(h.ev('mine', T0));
      await h.run();
      expect(setAside(h)).toEqual([{ kind: 'calendar', key: TEAM.id, code: 'google-calendar-calendar-refused' }]);
      h.events.set(TEAM.id, [h.ev('team', T0 + DAY)]);
      // Inside its wait, the calendar is not read.
      h.advance(3_600_000 / 2);
      const before = h.api.calls.length;
      await h.run();
      expect(h.api.calls.slice(before).some((u) => u.pathname.includes(encodeURIComponent(TEAM.id)))).toBe(false);
      expect(h.stored(TEAM.id, 'team')).toBeUndefined();
      h.advance(pastWait);
      await h.run();
      expect(h.stored(TEAM.id, 'team')).toBeDefined();
      expect(setAside(h)).toEqual([]);
      expect(googleCalendarCalendars(h.db, h.account.id).find((c) => c.calendar_id === TEAM.id)).toMatchObject({
        state: 'listed',
        error_code: null,
      });
    } finally {
      close(h.db);
    }
  });

  const tries = (h: ReturnType<typeof harness>, kind: string): number[] =>
    h.db
      .prepare('SELECT tries FROM source_set_aside_items WHERE account_id=? AND kind=? ORDER BY item_key')
      .pluck()
      .all(h.account.id, kind) as number[];
  const teamEvents = (u: URL): boolean => u.pathname.includes(`/calendars/${encodeURIComponent(TEAM.id)}/events`);

  // Review S1: a calendar that gave no answer is not visited. The walk does not complete, and the run records no success.
  it('does not complete the walk when 1 calendar gives no answer', async () => {
    const h = harness({ calendars: [PRIMARY, TEAM], intercept: (u) => (teamEvents(u) ? { status: 503 } : undefined) });
    try {
      h.events.get(ME)!.push(h.ev('mine', T0));
      h.events.set(TEAM.id, [h.ev('team', T0)]);
      await h.run();
      expect(setAside(h)).toEqual([{ kind: 'calendar', key: TEAM.id, code: 'google-calendar-calendar-unavailable' }]);
      expect(h.stored(ME, 'mine')).toBeDefined();
      expect(h.checkpoint()).toMatchObject({ walkCompletedAt: null, lastSuccessAt: null });
      // Inside its wait, the calendar is not read, and it still does not count as visited.
      h.advance(3_600_000 / 2);
      await h.run();
      expect(h.checkpoint()).toMatchObject({ walkCompletedAt: null, lastSuccessAt: null });
    } finally {
      close(h.db);
    }
  });

  it('ends the run as a Google Calendar outage when no calendar of the list answers', async () => {
    const h = harness({
      calendars: [PRIMARY, TEAM],
      intercept: (u) => (u.pathname.includes('/events') ? { status: 503 } : undefined),
    });
    try {
      h.events.set(TEAM.id, []);
      await expect(h.run()).rejects.toMatchObject({ code: 'google-calendar-unavailable' });
      expect(setAside(h).map((r) => r.code)).toEqual([
        'google-calendar-calendar-unavailable',
        'google-calendar-calendar-unavailable',
      ]);
    } finally {
      close(h.db);
    }
  });

  // Review S8: a due calendar whose first page answers and whose later page fails keeps its tries, so its wait grows.
  it('keeps the tries of a due calendar whose later page fails in the same run', async () => {
    let refused = true;
    const h = harness({
      calendars: [PRIMARY, TEAM],
      pageSize: 1,
      intercept: (u) =>
        teamEvents(u) && (refused || u.searchParams.has('pageToken')) ? { status: refused ? 403 : 503 } : undefined,
    });
    try {
      h.events.set(TEAM.id, [h.ev('t1', T0), h.ev('t2', T0 + DAY)]);
      await h.run();
      expect(tries(h, 'calendar')).toEqual([1]);
      refused = false;
      h.advance(pastWait);
      await h.run();
      expect(setAside(h)).toEqual([{ kind: 'calendar', key: TEAM.id, code: 'google-calendar-calendar-unavailable' }]);
      expect(tries(h, 'calendar')).toEqual([2]);
    } finally {
      close(h.db);
    }
  });

  /** The next try of each set-aside calendar of the account. */
  const nextTries = (h: ReturnType<typeof harness>): number[] =>
    h.db
      .prepare("SELECT next_try_at FROM source_set_aside_items WHERE account_id=? AND kind='calendar'")
      .pluck()
      .all(h.account.id) as number[];

  // Review S6: a due calendar is taken only where the run reads it. A run whose page budget ends before the walk reaches
  // the calendar does not move its next try.
  it('keeps a due calendar due when the page budget ends the run before the walk reaches it', async () => {
    let refused = true;
    const h = harness({
      calendars: [PRIMARY, TEAM],
      pageSize: 1,
      intercept: (u) => (refused && teamEvents(u) ? { status: 403 } : undefined),
    });
    try {
      h.events.set(TEAM.id, [h.ev('team', T0 + DAY)]);
      await h.run();
      expect(setAside(h)).toEqual([{ kind: 'calendar', key: TEAM.id, code: 'google-calendar-calendar-refused' }]);
      refused = false;
      h.advance(pastWait);
      // The primary calendar has 2 changed events, 1 for each page: the budget ends the run on its first page.
      h.events.set(ME, [
        h.ev('c1', T0 + 2 * DAY, { updated: iso(h.clock - 1_000) }),
        h.ev('c2', T0 + 3 * DAY, { updated: iso(h.clock - 1_000) }),
      ]);
      expect((await h.run({ maxCommittedPages: 1 })).yielded).toBe(true);
      expect(h.stored(TEAM.id, 'team')).toBeUndefined();
      expect(nextTries(h).every((at) => at <= h.clock)).toBe(true);
      // The next run, at the same time, still reads the calendar.
      await h.run();
      expect(h.stored(TEAM.id, 'team')).toBeDefined();
      expect(setAside(h)).toEqual([]);
    } finally {
      close(h.db);
    }
  });

  // Review of 8df0c795: a due calendar whose pass the page budget cuts goes on at the next run. It does not wait for its
  // next due time.
  it('goes on with the pass of a due calendar at the next run when the page budget cuts it', async () => {
    let refused = true;
    const h = harness({
      calendars: [PRIMARY, TEAM],
      pageSize: 1,
      intercept: (u) => (refused && teamEvents(u) ? { status: 403 } : undefined),
    });
    try {
      h.events.set(TEAM.id, [h.ev('t1', T0 + DAY), h.ev('t2', T0 + 2 * DAY), h.ev('t3', T0 + 3 * DAY)]);
      await h.run();
      expect(tries(h, 'calendar')).toEqual([1]);
      refused = false;
      h.advance(pastWait);
      // The budget ends the run after the first page of the calendar's walk.
      expect((await h.run({ maxCommittedPages: 1 })).yielded).toBe(true);
      expect(setAside(h)).toHaveLength(1);
      // The next run, at the same time, goes on from the next page and completes the pass.
      expect((await h.run()).yielded).toBeFalsy();
      for (const id of ['t1', 't2', 't3']) expect(h.stored(TEAM.id, id)).toBeDefined();
      expect(setAside(h)).toEqual([]);
    } finally {
      close(h.db);
    }
  });

  // Review S5: the key of an event with no id is a digest of its stable fields, so each read of it gives the same key.
  it('gives an event with no id the same key at each read, also after its etag and change time move', async () => {
    const h = harness();
    try {
      const { id: _id, ...noId } = h.ev('x', T0 + 2 * DAY, { updated: iso(T0 + 3_600_000) });
      h.events.set(ME, [h.ev('a', T0 + DAY), noId as GcalEvent]);
      await h.run();
      const first = setAside(h);
      expect(first).toEqual([
        { kind: 'event', key: expect.stringMatching(/^page:/), code: 'google-calendar-event-unreadable' },
      ]);
      // The catch-up of the next run lists the event again, with a new etag and change time.
      h.advance(DAY);
      h.events.set(ME, [h.ev('a', T0 + DAY), { ...noId, etag: '"x2"', updated: iso(h.clock - 1_000) } as GcalEvent]);
      await h.run();
      expect(setAside(h)).toEqual(first);
    } finally {
      close(h.db);
    }
  });

  it('reads a due series that still fails once in its run, so its tries grow by 1', async () => {
    const h = harness({
      masters: new Map([['w', { recurrence: ['RRULE:FREQ=WEEKLY'] }]]),
      intercept: (u) => (u.pathname.endsWith('/events/w') ? { status: 503 } : undefined),
    });
    try {
      h.events.set(ME, [h.ev('w_1', T0 + 2 * DAY, { recurringEventId: 'w' })]);
      await h.run();
      expect(tries(h, 'series')).toEqual([1]);
      h.advance(pastWait);
      // The occurrence changed, so the catch-up of this run lists it again.
      h.events.set(ME, [h.ev('w_1', T0 + 2 * DAY, { recurringEventId: 'w', updated: iso(h.clock - 1_000) })]);
      await h.run();
      expect(tries(h, 'series')).toEqual([2]);
    } finally {
      close(h.db);
    }
  });

  // Review S9: the retry of a series sets aside an occurrence of another form in its range, as an event.
  it('sets aside an occurrence of another form that the retry of a series reads', async () => {
    let dead = true;
    const h = harness({
      masters: new Map([['w', { recurrence: ['RRULE:FREQ=WEEKLY'] }]]),
      intercept: (u) => (dead && u.pathname.endsWith('/events/w') ? { status: 503 } : undefined),
    });
    try {
      const odd = h.ev('w_2', T0 + 9 * DAY, { recurringEventId: 'w' });
      h.events.set(ME, [h.ev('w_1', T0 + 2 * DAY, { recurringEventId: 'w' }), odd]);
      await h.run();
      h.events.set(ME, [
        h.ev('w_1', T0 + 2 * DAY, { recurringEventId: 'w' }),
        { ...odd, status: 'changed' } as unknown as GcalEvent,
      ]);
      dead = false;
      h.advance(pastWait);
      await h.run();
      const day = new Date(T0 + 9 * DAY).toISOString().slice(0, 10);
      expect(h.stored(ME, 'w_1')).toMatchObject({ seriesId: 'w' });
      expect(setAside(h)).toEqual([
        { kind: 'event', key: eventAsideKey(ME, 'w_2', day), code: 'google-calendar-event-unreadable' },
      ]);
    } finally {
      close(h.db);
    }
  });

  it('completes the first walk when the only calendar that is not read is set aside', async () => {
    const h = harness({ calendars: [PRIMARY, TEAM] });
    try {
      h.events.get(ME)!.push(h.ev('mine', T0));
      expect(accountImporting(h.db, 'google-calendar', h.account.id)).toBe(true);
      await h.run();
      expect(setAside(h)).toEqual([{ kind: 'calendar', key: TEAM.id, code: 'google-calendar-calendar-refused' }]);
      expect(h.checkpoint()).toMatchObject({ walkCompletedAt: T0, lastSuccessAt: T0 });
      expect(accountImporting(h.db, 'google-calendar', h.account.id)).toBe(false);
    } finally {
      close(h.db);
    }
  });
});
