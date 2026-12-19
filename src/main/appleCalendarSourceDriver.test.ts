/**
 * The Apple Calendar run: account refusal, the windowed walk and its
 * checkpoints, resume, the moving future edge, and the keep-and-mark pass with
 * every gate that must hold before anything is marked gone.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../db';
import { runAppleCalendarSource, settleAppleCalendarWalk } from './appleCalendarSourceDriver';
import {
  activateIcloudCalendarAccount,
  appleCalendarAccountState,
  disableAppleCalendarAccount,
} from '../db/apple/appleCalendarAccounts';
import { appleCalendarCalendars } from '../db/apple/appleCalendar';
import { recordSetAside } from '../db/source/sourceSetAside';
import { sourceCheckpoint } from '../db/source/sourceSync';
import {
  createFakeIcloudCalendar,
  FAKE_ICLOUD_ADDRESS,
  fakeAllDayEvent,
  fakeCalendar,
  fakeEvent,
} from '../connectors/apple-calendar/testing/fakeIcloudCalendar';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAt } from '../db/testing/openAt';
import { allDayKey } from '../shared/web/allDayDate';
import {
  APPLE_CALENDAR_STREAM,
  FUTURE_WINDOW_MS,
  PAST_WINDOW_MS,
  SLICE_MS,
  parseAppleCalendarCheckpoint,
} from '../connectors/apple-calendar/source-connector';
import type { RawEvent } from '../connectors/apple-calendar/rawEvent';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { withRunActivity } from '../shared/node/runActivity';
import { BrowserNeedsUpdateError } from '../shared/node/browser-session/errors';
import { IcloudUnavailableError } from '../shared/node/browser-session/icloud';

const NOW = Date.UTC(2026, 5, 1, 12, 0, 0);
const DAY = 86_400_000;
const SLICES = Math.ceil((PAST_WINDOW_MS + FUTURE_WINDOW_MS) / SLICE_MS);

function setup(events: RawEvent[] = [], over: Parameters<typeof createFakeIcloudCalendar>[0] = {}) {
  const db = open(':memory:');
  const account = activateIcloudCalendarAccount(db, FAKE_ICLOUD_ADDRESS);
  const client = createFakeIcloudCalendar({ events, ...over });
  let walk = 0;
  const run = (opts: Partial<Parameters<typeof runAppleCalendarSource>[2]> = {}) =>
    runAppleCalendarSource(
      db,
      { ...account, generation: currentGeneration(db, account.id) },
      {
        client,
        workDomains: ['acme.test'],
        signal: new AbortController().signal,
        now: () => NOW,
        newWalkId: () => `walk-${++walk}`,
        log: () => {},
        ...opts,
      },
    );
  return { db, account, client, run };
}
const currentGeneration = (db: Db, id: string): number =>
  (db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(id) as { generation: number })
    .generation;
const rows = (db: Db): Array<{ external_id: string; removed_at: number | null; last_seen_walk: string | null }> =>
  db
    .prepare('SELECT external_id,removed_at,last_seen_walk FROM apple_calendar_events ORDER BY external_id')
    .all() as never;
const checkpoint = (db: Db, accountId: string) =>
  parseAppleCalendarCheckpoint(sourceCheckpoint(db, accountId, APPLE_CALENDAR_STREAM));

describe('Apple Calendar source driver', () => {
  it('refuses before reading when the signed-in Apple Account is another account, and stores nothing', async () => {
    const t = setup([fakeEvent()], { account: 'someone-else@icloud.example' });
    try {
      await expect(t.run()).rejects.toMatchObject({ code: 'apple-calendar-account-unavailable' });
      expect(t.client.reads).toEqual([]);
      expect(rows(t.db)).toEqual([]);
    } finally {
      t.db.close();
    }
  });

  it('refuses before reading when the account has no calendar', async () => {
    const t = setup([fakeEvent()], { calendars: [] });
    try {
      await expect(t.run()).rejects.toMatchObject({ code: 'apple-calendar-account-unavailable' });
      expect(t.client.reads).toEqual([]);
      expect(appleCalendarAccountState(t.db, t.account.id).last_error).toBe('apple-calendar-account-unavailable');
    } finally {
      t.db.close();
    }
  });

  // Value: protects=no class name reaches Content or Inbox as "Last import: BrowserNeedsUpdateError"; fails_when=the
  // failure of a browser state or an unknown error is stored by its class name; why_new=make-source-imports-resilient
  // 13.3; seam=runAppleCalendarSource recordFailure
  it('stores the safe code of a failed walk, never the class name of its error', async () => {
    const t = setup([fakeEvent()]);
    try {
      const fail = (error: Error) => {
        t.client.eventsInRange = async () => {
          throw error;
        };
      };
      fail(new BrowserNeedsUpdateError('icloud.calendar.events'));
      await expect(t.run()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(appleCalendarAccountState(t.db, t.account.id).last_error).toBe('source-needs-update');
      fail(new IcloudUnavailableError(503));
      await expect(t.run()).rejects.toBeInstanceOf(IcloudUnavailableError);
      expect(appleCalendarAccountState(t.db, t.account.id).last_error).toBe('icloud-unavailable');
      // An error with no code of the table is the general code.
      fail(new TypeError('boom'));
      await expect(t.run()).rejects.toMatchObject({ code: 'apple-calendar-read-failed' });
      expect(appleCalendarAccountState(t.db, t.account.id).last_error).toBe('apple-calendar-read-failed');
    } finally {
      t.db.close();
    }
  });

  it("walks the fixed window in slices scoped to the account's calendars", async () => {
    const t = setup([fakeEvent({ startMs: NOW + DAY })], {
      calendars: [fakeCalendar(), fakeCalendar({ identifier: 'cal-2', title: 'Personal' })],
    });
    try {
      const result = await t.run();
      expect(t.client.reads).toHaveLength(SLICES);
      expect(t.client.reads[0]).toMatchObject({
        startMs: NOW - PAST_WINDOW_MS,
        endMs: NOW - PAST_WINDOW_MS + SLICE_MS,
      });
      expect(t.client.reads[0]!.calendarIds).toEqual(['cal-1', 'cal-2']);
      expect(t.client.reads.at(-1)).toMatchObject({ endMs: NOW + FUTURE_WINDOW_MS });
      expect(result.contentSeen).toBe(1);
      expect(rows(t.db)).toEqual([{ external_id: 'ext-1', removed_at: null, last_seen_walk: 'walk-1' }]);
      const cp = checkpoint(t.db, t.account.id)!;
      expect(cp).toMatchObject({ walkId: 'walk-1', sliceStart: cp.upper, sawEvents: true, slicesDone: SLICES });
      expect(appleCalendarAccountState(t.db, t.account.id)).toMatchObject({
        first_walk_complete: 1,
        cutover_phase: 'complete',
        last_error: null,
      });
      // Coverage records the account's calendars.
      expect(appleCalendarCalendars(t.db, t.account.id).map((c) => c.calendar_id)).toEqual(['cal-2', 'cal-1']);
    } finally {
      t.db.close();
    }
  });

  it('resumes an interrupted walk from committed progress, without duplicating records', async () => {
    const t = setup([fakeEvent({ startMs: NOW - PAST_WINDOW_MS + 1000 })]);
    try {
      // Stop after the third slice: a crash, an abort, a quit.
      await expect(
        t.run({
          afterAccept: async () => {
            if (t.client.reads.length >= 3) throw new Error('stopped');
          },
        }),
      ).rejects.toThrow('stopped');
      const interrupted = checkpoint(t.db, t.account.id)!;
      expect(interrupted.slicesDone).toBe(3);
      expect(interrupted.sliceStart).toBeLessThan(interrupted.upper);
      expect(rows(t.db)).toHaveLength(1);
      expect(appleCalendarAccountState(t.db, t.account.id).first_walk_complete).toBe(0);

      const fetchesBefore = t.client.reads.length;
      await t.run();
      // The same walk continued where it left off: no slice re-read from the start.
      const done = checkpoint(t.db, t.account.id)!;
      expect(done.walkId).toBe('walk-1');
      expect(t.client.reads.length - fetchesBefore).toBe(SLICES - 3);
      expect(t.client.reads[fetchesBefore]).toMatchObject({ startMs: interrupted.sliceStart });
      expect(rows(t.db)).toHaveLength(1);
    } finally {
      t.db.close();
    }
  });

  it('yields after one committed slice, counts it, and resumes without re-publishing', async () => {
    const t = setup([
      fakeEvent({ externalId: 'a', startMs: NOW - PAST_WINDOW_MS + 1000 }),
      fakeEvent({ externalId: 'b', startMs: NOW - PAST_WINDOW_MS + SLICE_MS + 1000 }),
      fakeEvent({ externalId: 'c', startMs: NOW + DAY }),
    ]);
    try {
      const slices: Array<{ yielded: boolean; counted: number; seen: number }> = [];
      for (let i = 0; i < SLICES + 5; i++) {
        let seen = 0;
        const result = await t.run({
          maxCommittedPages: 1,
          afterAccept: async (e) => {
            if (e.type === 'batch') seen += e.mutations.filter((m) => m.type === 'upsert').length;
          },
        });
        slices.push({ yielded: result.yielded === true, counted: result.contentSeen, seen });
        if (!result.yielded) break;
      }
      expect(slices[0]).toEqual({ yielded: true, counted: 1, seen: 1 });
      expect(slices.at(-1)?.yielded).toBe(false);
      for (const slice of slices) expect(slice.counted).toBe(slice.seen);
      // One walk, each slice read once across all dispatches.
      expect(t.client.reads).toHaveLength(SLICES);
      expect(rows(t.db).map((r) => r.external_id)).toEqual(['a', 'b', 'c']);
      expect(t.db.prepare('SELECT max(revision) r FROM source_records WHERE account_id=?').get(t.account.id)).toEqual({
        r: 1,
      });
    } finally {
      t.db.close();
    }
  });

  it('starts a new walk once the last one finished, and imports what the future edge reached', async () => {
    const later = NOW + 40 * DAY;
    const t = setup([fakeEvent()]);
    try {
      await t.run();
      const first = checkpoint(t.db, t.account.id)!;
      // A new occurrence appears beyond the old future edge.
      t.client.setEvents([fakeEvent(), fakeEvent({ externalId: 'ext-2', startMs: NOW + FUTURE_WINDOW_MS + 10 * DAY })]);
      await t.run({ now: () => later, newWalkId: () => 'walk-2' });
      const second = checkpoint(t.db, t.account.id)!;
      expect(second.walkId).toBe('walk-2');
      expect(second.upper).toBeGreaterThan(first.upper);
      expect(rows(t.db).map((r) => r.external_id)).toEqual(['ext-1', 'ext-2']);
      // An occurrence that fell behind the past edge is retained, not deleted.
      expect(rows(t.db).every((r) => r.removed_at === null)).toBe(true);
    } finally {
      t.db.close();
    }
  });

  it('marks an occurrence a complete walk no longer returns, and clears the mark when it is seen again', async () => {
    const t = setup([fakeEvent(), fakeEvent({ externalId: 'ext-2', startMs: NOW + 2 * DAY })]);
    try {
      await t.run();
      expect(rows(t.db).map((r) => r.removed_at)).toEqual([null, null]);

      // The user deletes one meeting in Calendar.
      t.client.setEvents([fakeEvent()]);
      await t.run({ newWalkId: () => 'walk-2' });
      expect(rows(t.db)).toEqual([
        { external_id: 'ext-1', removed_at: null, last_seen_walk: 'walk-2' },
        { external_id: 'ext-2', removed_at: NOW, last_seen_walk: 'walk-1' },
      ]);
      // Kept, not deleted: the record is still live and readable.
      expect(
        (t.db.prepare("SELECT count(*) AS n FROM source_records WHERE state='live'").get() as { n: number }).n,
      ).toBe(2);

      // It comes back (it was a sync blip): the mark clears.
      t.client.setEvents([fakeEvent(), fakeEvent({ externalId: 'ext-2', startMs: NOW + 2 * DAY })]);
      await t.run({ newWalkId: () => 'walk-3' });
      expect(rows(t.db).map((r) => [r.external_id, r.removed_at])).toEqual([
        ['ext-1', null],
        ['ext-2', null],
      ]);
    } finally {
      t.db.close();
    }
  });

  // Value: protects=a held occurrence that a walk could not read keeps its record; fails_when=its set-aside entry has
  // a `page:` key or a key with no day, which the completion pass cannot read, so the pass marks the held occurrence
  // removed; why_new=review M5; seam=settleAppleCalendarWalk
  it.each([
    ['a key with no usable key', 'page:home:0123456789abcdef'],
    ['a key with no day', JSON.stringify(['evt-2', null])],
  ])('marks no held occurrence removed when a walk set aside an occurrence with %s', async (_name, key) => {
    const second = fakeEvent({ externalId: 'ext-2', eventIdentifier: 'evt-2', startMs: NOW + 2 * DAY });
    const t = setup([fakeEvent(), second]);
    try {
      await t.run();
      // The next walk gets the second occurrence in another form: it is set aside.
      t.client.setEvents([fakeEvent()]);
      const read = t.client.eventsInRange.bind(t.client);
      t.client.eventsInRange = async (startMs, endMs, ids, o) => {
        const range = await read(startMs, endMs, ids, o);
        const has = second.startMs >= startMs && second.startMs < endMs;
        return has
          ? {
              ...range,
              setAside: [{ kind: 'event', key, containerKey: 'home', code: 'apple-calendar-event-unreadable' }],
            }
          : range;
      };
      await t.run({ newWalkId: () => 'walk-2' });
      expect(rows(t.db).map((r) => [r.external_id, r.removed_at])).toEqual([
        ['ext-1', null],
        ['ext-2', null],
      ]);
    } finally {
      t.db.close();
    }
  });

  // Value: protects=an occurrence with no day leaves the list once iCloud gives it in its form; fails_when=its key
  // has no day to read again, so it stays set aside for ever; why_new=review M5; seam=AppleCalendarSourceConnector
  it('reads a due occurrence with no day again by the whole walk, and keeps it while the walk sets it aside', async () => {
    const key = JSON.stringify(['evt-2', null]);
    const t = setup([fakeEvent()]);
    const tries = () =>
      t.db.prepare('SELECT tries FROM source_set_aside_items WHERE item_key=?').pluck().get(key) as number | undefined;
    try {
      recordSetAside(
        t.db,
        t.account.id,
        [{ kind: 'event', key, containerKey: 'home', code: 'apple-calendar-event-unreadable' }],
        NOW - 2 * DAY,
      );
      const read = t.client.eventsInRange.bind(t.client);
      let again = true;
      t.client.eventsInRange = async (startMs, endMs, ids, o) => {
        const range = await read(startMs, endMs, ids, o);
        return again && startMs <= NOW && NOW < endMs
          ? {
              ...range,
              setAside: [{ kind: 'event', key, containerKey: 'home', code: 'apple-calendar-event-unreadable' }],
            }
          : range;
      };
      await t.run();
      expect(tries()).toBe(2);
      again = false;
      await t.run({ now: () => NOW + 3 * DAY, newWalkId: () => 'walk-2' });
      expect(tries()).toBeUndefined();
    } finally {
      t.db.close();
    }
  });

  it('marks nothing on an empty, partial, fenced or out-of-window read', async () => {
    const t = setup([fakeEvent()]);
    try {
      await t.run();

      // 1. A complete walk that saw nothing at all: not evidence of an empty calendar.
      t.client.setEvents([]);
      await t.run({ newWalkId: () => 'walk-empty' });
      expect(rows(t.db).map((r) => r.removed_at)).toEqual([null]);
      expect(appleCalendarAccountState(t.db, t.account.id).last_error).toBe('apple-calendar-empty-read');

      // 2. A partial walk: interrupted before its window was covered.
      t.client.setEvents([fakeEvent({ externalId: 'ext-2', startMs: NOW - PAST_WINDOW_MS + 1000 })]);
      await expect(
        t.run({
          newWalkId: () => 'walk-partial',
          afterAccept: async () => {
            if (t.client.reads.length >= 40) throw new Error('stopped');
          },
        }),
      ).rejects.toThrow('stopped');
      expect(rows(t.db).map((r) => r.removed_at)).toEqual([null, null]);

      // 3. A settle for a walk the account no longer owns marks nothing.
      const account = { ...t.account, generation: currentGeneration(t.db, t.account.id) };
      expect(settleAppleCalendarWalk(t.db, { ...account, generation: account.generation + 1 }, NOW)).toBe(0);

      // 4. A disconnected account cannot be settled at all.
      t.db
        .prepare(
          "UPDATE source_checkpoints SET checkpoint_json=json_set(checkpoint_json,'$.sliceStart',json_extract(checkpoint_json,'$.upper'))",
        )
        .run();
      disableAppleCalendarAccount(t.db, t.account.id);
      expect(() => settleAppleCalendarWalk(t.db, account, NOW)).toThrow('stale-generation');
      expect(rows(t.db).map((r) => r.removed_at)).toEqual([null, null]);
    } finally {
      t.db.close();
    }
  });

  it('keeps a cancelled occurrence with the time Brief first learned it', async () => {
    const t = setup([fakeEvent()]);
    try {
      await t.run();
      expect(t.db.prepare('SELECT status,cancelled_at FROM apple_calendar_events').get()).toEqual({
        status: 'confirmed',
        cancelled_at: null,
      });

      t.client.setEvents([fakeEvent({ status: 3 })]);
      await t.run({ newWalkId: () => 'walk-2' });
      expect(t.db.prepare('SELECT status,cancelled_at,removed_at FROM apple_calendar_events').get()).toEqual({
        status: 'canceled',
        cancelled_at: NOW,
        removed_at: null,
      });

      // A later walk does not restamp the cancellation.
      await t.run({ now: () => NOW + DAY, newWalkId: () => 'walk-3' });
      expect(t.db.prepare('SELECT cancelled_at FROM apple_calendar_events').get()).toEqual({ cancelled_at: NOW });
    } finally {
      t.db.close();
    }
  });

  it('refuses a second concurrent run for one account and stops on a generation bump', async () => {
    const t = setup([fakeEvent()]);
    try {
      const first = t.run({
        beforeAccept: async () => {
          await new Promise((r) => setTimeout(r, 1));
        },
      });
      await expect(t.run()).rejects.toThrow('apple-calendar-import-already-running');
      await first;

      disableAppleCalendarAccount(t.db, t.account.id);
      activateIcloudCalendarAccount(t.db, FAKE_ICLOUD_ADDRESS);
      await expect(
        runAppleCalendarSource(t.db, t.account, {
          client: t.client,
          workDomains: [],
          signal: new AbortController().signal,
          now: () => NOW,
          log: () => {},
        }),
      ).rejects.toThrow('stale-apple-calendar-request');
    } finally {
      t.db.close();
    }
  });

  it('stops at the next fenced check when the run is aborted', async () => {
    const t = setup([fakeEvent()]);
    const abort = new AbortController();
    try {
      await expect(t.run({ signal: abort.signal, beforeAccept: async () => abort.abort() })).rejects.toThrow();
      expect(checkpoint(t.db, t.account.id)).toBeNull();
      expect(rows(t.db)).toEqual([]);
    } finally {
      t.db.close();
    }
  });

  it('a re-walk after a Google account is added stores the new context once, then nothing (add-multiple-google-accounts)', async () => {
    const party = (email: string) => ({
      name: '',
      url: `mailto:${email}`,
      status: 2,
      role: 1,
      type: 1,
      isCurrentUser: false,
    });
    const t = setup([fakeEvent({ startMs: NOW + DAY, attendees: [party('me@work.test'), party('friend@gmail.com')] })]);
    try {
      const stored = () =>
        t.db
          .prepare(
            `SELECT r.revision, e.context FROM source_records r
        JOIN apple_calendar_events e ON e.record_id=r.id WHERE r.account_id=?`,
          )
          .get(t.account.id);
      await t.run();
      expect(stored()).toEqual({ revision: 1, context: 'ambiguous' });
      activateGmail(t.db, 'me@work.test', 0);
      await t.run();
      expect(stored()).toEqual({ revision: 2, context: 'personal' });
      await t.run();
      expect(stored()).toEqual({ revision: 2, context: 'personal' });
    } finally {
      t.db.close();
    }
  });
});

describe('Apple Calendar all-day dates across migration 047', () => {
  it('re-delivers an all-day occurrence with exactly the migrated values, at most one revision later', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-047-walk-'));
    try {
      const path = join(dir, 'brief.db');
      // The mapper's input shape: no zone, 2026-06-05 from midnight to 23:59:59, within the walk window.
      const client = createFakeIcloudCalendar({ events: [fakeAllDayEvent('2026-06-05')] });
      const walk = async (db: Db, id: string) => {
        const account = activateIcloudCalendarAccount(db, FAKE_ICLOUD_ADDRESS);
        await runAppleCalendarSource(
          db,
          { ...account, generation: currentGeneration(db, account.id) },
          {
            client,
            workDomains: [],
            signal: new AbortController().signal,
            now: () => NOW,
            newWalkId: () => id,
            log: () => {},
          },
        );
      };
      const old = openAt(path, 44);
      await walk(old, 'walk-old');
      // What an older build left: the end stored inclusive (the last day).
      old.prepare('UPDATE apple_calendar_events SET end_date=start_date WHERE all_day=1').run();
      const before = old
        .prepare(
          'SELECT r.id,r.revision,e.occurrence_key FROM source_records r JOIN apple_calendar_events e ON e.record_id=r.id',
        )
        .get() as { id: string; revision: number; occurrence_key: string };
      old.close();

      const db = open(path);
      try {
        const stored = () =>
          db
            .prepare(
              'SELECT record_id,start_date,end_date,timestamp,occurrence_key,removed_at FROM apple_calendar_events',
            )
            .all();
        const migrated = stored();
        expect(migrated).toEqual([
          {
            record_id: before.id,
            start_date: '2026-06-05',
            end_date: '2026-06-06',
            timestamp: allDayKey('2026-06-05'),
            occurrence_key: '2026-06-05',
            removed_at: null,
          },
        ]);
        await walk(db, 'walk-new');
        // The same record, the same values: nothing re-keyed, duplicated or marked gone.
        expect(stored()).toEqual(migrated);
        const after = db.prepare('SELECT revision FROM source_records WHERE id=?').get(before.id) as {
          revision: number;
        };
        expect(after.revision - before.revision).toBeLessThanOrEqual(1);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Apple Calendar keep-and-mark at the window edge (fix-all-day-calendar-dates)', () => {
  it('marks an all-day occurrence the walk read at the lower edge once it is gone, though its date key is below the bound', async () => {
    // 02:00Z is 22:00 the evening before in New York: the window's first all-day
    // date starts at 04:00Z, inside the window, while its UTC key 00:00Z is below it.
    const edgeNow = Date.UTC(2026, 5, 1, 2, 0, 0);
    const lower = edgeNow - PAST_WINDOW_MS;
    const edgeDate = new Date(lower).toISOString().slice(0, 10);
    const allDay = fakeAllDayEvent(edgeDate, 1, { externalId: 'ext-edge' }, 'America/New_York');
    const timed = fakeEvent({ externalId: 'ext-mid', startMs: edgeNow + DAY });
    expect(allDay.startMs).toBeGreaterThanOrEqual(lower);
    expect(allDayKey(edgeDate)).toBeLessThan(lower);
    const t = setup([allDay, timed]);
    try {
      await t.run({ now: () => edgeNow, zone: 'America/New_York' });
      expect(rows(t.db).map((r) => [r.external_id, r.removed_at])).toEqual([
        ['ext-edge', null],
        ['ext-mid', null],
      ]);
      t.client.setEvents([timed]);
      await t.run({ now: () => edgeNow, zone: 'America/New_York' });
      expect(rows(t.db).map((r) => [r.external_id, r.removed_at === null])).toEqual([
        ['ext-edge', false],
        ['ext-mid', true],
      ]);
    } finally {
      t.db.close();
    }
  });
});

// Value: protects=the accepted refusal of unusable source times (user decision 2026-10-23, source-today delta
// "Unusable time refused at acquisition"): such an occurrence is not stored, is counted in the walk's diagnostic
// line, and held occurrences stay; fails_when=it is stored with a guessed time or silently dropped from the count;
// why_new=complete-uat-ws07 task 3.2
it('refuses occurrences it cannot store truthfully and counts them in the walk line', async () => {
  const lines: string[] = [];
  const t = setup([
    fakeEvent({ startMs: NOW + DAY }),
    fakeEvent({ externalId: '', eventIdentifier: 'no-id', startMs: NOW + 2 * DAY }),
    fakeAllDayEvent('2026-06-04', 1, { externalId: 'ext-backwards', endDay: '2026-06-04' }),
  ]);
  try {
    await t.run({ log: (line: string) => lines.push(line) });
    expect(rows(t.db).map((r) => r.external_id)).toEqual(['ext-1']);
    expect(lines.find((line) => line.startsWith('[calendar] walk'))).toMatch(/raw=3 mapped=1/);
  } finally {
    t.db.close();
  }
});

// Value: protects=Apple Calendar's oldest-first walk shows how far it has reached inside its window, never past today (show-import-progress D4); fails_when=a slice commit stops noting its span, or the span runs into the future; why_new=no progress was noted; seam=none (withRunActivity)
describe('Apple Calendar import progress', () => {
  it('notes the span each committed slice reaches, oldest first, up to today', async () => {
    const t = setup([fakeEvent({ startMs: NOW + DAY })]);
    try {
      const spans: Array<{ oldest: number; newest: number }> = [];
      await withRunActivity(
        (note) => {
          if (note?.span) spans.push(note.span);
        },
        () => t.run(),
      );
      expect(spans[0]).toEqual({ oldest: NOW - PAST_WINDOW_MS, newest: NOW - PAST_WINDOW_MS + SLICE_MS });
      expect(spans.at(-1)).toEqual({ oldest: NOW - PAST_WINDOW_MS, newest: NOW });
      expect(spans.every((s) => s.newest <= NOW)).toBe(true);
    } finally {
      t.db.close();
    }
  });
});
