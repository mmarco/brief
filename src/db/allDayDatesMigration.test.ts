/** Migration 047 (fix-all-day-calendar-dates) on an owned temporary profile at 044. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
import { stepContactProjection } from './contacts/contactProjection';
import { ensureSourceAccount, setSourceEnabled } from './source/sourceAccounts';
import { allDayKey } from '../shared/web/allDayDate';
import type { SourcePayload } from '../source/contract';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const NY_MIDNIGHT = (date: string): number => Date.parse(`${date}T04:00:00Z`);

/** An all-day occurrence exactly as an older build stored it. */
function allDay(start: string, end: string, timestamp: number, timeZone: string | null) {
  return (p: SourcePayload): void => {
    if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') return;
    p.allDay = true;
    if (p.source === 'apple-calendar') p.floating = false;
    p.start = { instant: null, date: start, timeZone };
    p.end = { instant: null, date: end, timeZone };
    p.timestamp = timestamp;
  };
}

/** The derived index row an older build would hold, with the record's stored timestamp. */
function indexed(db: Db, recordId: string): void {
  db.prepare(
    `INSERT INTO rag_documents(record_id,account_id,kind,revision,title,text_hash,timestamp,context,body_status,indexed_at)
    SELECT r.id,r.account_id,r.kind,r.revision,'t','h',
      COALESCE((SELECT timestamp FROM apple_calendar_events WHERE record_id=r.id),(SELECT timestamp FROM google_calendar_events WHERE record_id=r.id),
        (SELECT timestamp FROM gmail_messages WHERE record_id=r.id)),'personal','ok',1
    FROM source_records r WHERE r.id=?`,
  ).run(recordId);
}

describe('migration 047: all-day dates repaired in place', () => {
  it('repairs Apple end dates and every all-day ordering key, and nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-047-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 44);
    // Apple, zone-less (the usual EventKit shape): end stored inclusive, key already UTC midnight.
    const oneDay = seedRecord(old, 'apple-calendar', 'one-day', {
      edit: allDay('2026-10-03', '2026-10-03', allDayKey('2026-10-03'), null),
    });
    // Apple with a zone, three days, ordered by that zone's midnight; on an account disconnected with its data kept.
    const kept = ensureSourceAccount(old, 'apple-calendar', 'calendar-account:kept');
    const threeDay = seedRecord(old, 'apple-calendar', 'three-day', {
      accountKey: 'calendar-account:kept',
      edit: allDay('2026-10-03', '2026-10-05', NY_MIDNIGHT('2026-10-03'), 'America/New_York'),
    });
    setSourceEnabled(old, kept.id, false);
    // Google, ordered by midnight in the calendar's zone.
    const google = seedRecord(old, 'google-calendar', 'all-day', {
      edit: allDay('2026-09-19', '2026-09-20', NY_MIDNIGHT('2026-09-19'), null),
    });
    // Rows the migration must leave alone.
    const timed = seedRecord(old, 'apple-calendar', 'timed');
    const googleTimed = seedRecord(old, 'google-calendar', 'timed');
    const mail = seedRecord(old, 'gmail', 'mail');
    for (const r of [oneDay, threeDay, google, timed, googleTimed, mail]) indexed(old, r.id);
    for (let i = 0; i < 20; i++) await stepContactProjection(old, 'US');
    const partiesBefore = old
      .prepare('SELECT record_id,ordinal,source_timestamp FROM source_participant_identifiers ORDER BY 1,2')
      .all() as Array<{ record_id: string; ordinal: number; source_timestamp: number | null }>;
    expect(partiesBefore.some((p) => p.record_id === threeDay.id)).toBe(true);
    const records = old
      .prepare('SELECT id,revision,input_hash,payload_hash,state FROM source_records ORDER BY id')
      .all();
    const keys = old.prepare('SELECT record_id,occurrence_key FROM apple_calendar_events ORDER BY 1').all();
    const untouched = (db: Db) => ({
      timed: db.prepare('SELECT * FROM apple_calendar_events WHERE record_id=?').get(timed.id),
      googleTimed: db.prepare('SELECT * FROM google_calendar_events WHERE record_id=?').get(googleTimed.id),
      mail: db.prepare('SELECT timestamp FROM gmail_messages WHERE record_id=?').get(mail.id),
      rag: db
        .prepare('SELECT record_id,timestamp FROM rag_documents WHERE record_id IN (?,?,?) ORDER BY 1')
        .all(timed.id, googleTimed.id, mail.id),
    });
    const before = untouched(old);
    old.close();

    const db = open(path);
    try {
      expect(db.prepare('SELECT 1 FROM schema_migrations WHERE version=47').get()).toBeTruthy();
      const apple = (id: string) =>
        db.prepare('SELECT start_date,end_date,timestamp FROM apple_calendar_events WHERE record_id=?').get(id);
      expect(apple(oneDay.id)).toEqual({
        start_date: '2026-10-03',
        end_date: '2026-10-04',
        timestamp: allDayKey('2026-10-03'),
      });
      // The kept, disconnected account's key is repaired too. A multi-day end is
      // ambiguous (inclusive or already exclusive), so it is left for the walk.
      expect(apple(threeDay.id)).toEqual({
        start_date: '2026-10-03',
        end_date: '2026-10-05',
        timestamp: allDayKey('2026-10-03'),
      });
      expect(
        db.prepare('SELECT start_date,end_date,timestamp FROM google_calendar_events WHERE record_id=?').get(google.id),
      ).toEqual({ start_date: '2026-09-19', end_date: '2026-09-20', timestamp: allDayKey('2026-09-19') });

      // Derived copies follow, and the index knows which rows are all-day.
      const rag = new Map(
        (
          db.prepare('SELECT record_id,timestamp,all_day FROM rag_documents').all() as Array<{
            record_id: string;
            timestamp: number;
            all_day: number;
          }>
        ).map((r) => [r.record_id, r]),
      );
      expect(rag.get(oneDay.id)).toMatchObject({ timestamp: allDayKey('2026-10-03'), all_day: 1 });
      expect(rag.get(threeDay.id)).toMatchObject({ timestamp: allDayKey('2026-10-03'), all_day: 1 });
      expect(rag.get(google.id)).toMatchObject({ timestamp: allDayKey('2026-09-19'), all_day: 1 });
      for (const id of [timed.id, googleTimed.id, mail.id]) expect(rag.get(id)?.all_day).toBe(0);
      const parties = db
        .prepare('SELECT record_id,source_timestamp FROM source_participant_identifiers WHERE record_id IN (?,?,?)')
        .all(oneDay.id, threeDay.id, google.id) as Array<{ record_id: string; source_timestamp: number }>;
      expect(parties.length).toBeGreaterThan(0);
      for (const p of parties)
        expect(p.source_timestamp).toBe(p.record_id === google.id ? allDayKey('2026-09-19') : allDayKey('2026-10-03'));

      // Identity, revisions, occurrence keys and every other row are unchanged.
      expect(
        db.prepare('SELECT id,revision,input_hash,payload_hash,state FROM source_records ORDER BY id').all(),
      ).toEqual(records);
      expect(db.prepare('SELECT record_id,occurrence_key FROM apple_calendar_events ORDER BY 1').all()).toEqual(keys);
      expect(untouched(db)).toEqual(before);
      const otherParties = db
        .prepare(
          `SELECT record_id,ordinal,source_timestamp FROM source_participant_identifiers
        WHERE record_id NOT IN (?,?,?) ORDER BY 1,2`,
        )
        .all(oneDay.id, threeDay.id, google.id);
      expect(otherParties).toEqual(
        partiesBefore.filter((p) => ![oneDay.id, threeDay.id, google.id].includes(p.record_id)),
      );
    } finally {
      db.close();
    }
  });

  it('applies on a profile that already recorded 045 but not 046', async () => {
    // The real profile's state: a build of preserve-attachment-filenames applied its 045 before it gained 046.
    const dir = mkdtempSync(join(tmpdir(), 'brief-047-after-045-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 44);
    const oneDay = seedRecord(old, 'apple-calendar', 'one-day', {
      edit: allDay('2026-10-03', '2026-10-03', allDayKey('2026-10-03'), null),
    });
    old.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(45,1)').run();
    old.close();
    const db = open(path);
    try {
      expect(
        db.prepare('SELECT version FROM schema_migrations WHERE version BETWEEN 45 AND 47 ORDER BY 1').pluck().all(),
      ).toEqual([45, 46, 47]);
      expect(db.prepare('SELECT end_date FROM apple_calendar_events WHERE record_id=?').pluck().get(oneDay.id)).toBe(
        '2026-10-04',
      );
    } finally {
      db.close();
    }
  });

  it('leaves a row whose stored date is not a real date, instead of failing the profile', async () => {
    // An older validator took any NNNN-NN-NN shape; SQLite reads 2026-13-01 as NULL
    // and rolls 2026-02-30 over, and a NULL key would abort 047 at every launch.
    const dir = mkdtempSync(join(tmpdir(), 'brief-047-bad-date-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 44);
    const month13 = seedRecord(old, 'google-calendar', 'month-13', {
      edit: allDay('2026-09-19', '2026-09-20', NY_MIDNIGHT('2026-09-19'), null),
    });
    const feb30 = seedRecord(old, 'apple-calendar', 'feb-30', {
      edit: allDay('2026-10-03', '2026-10-03', 12345, null),
    });
    const good = seedRecord(old, 'google-calendar', 'good', {
      edit: allDay('2026-09-21', '2026-09-22', NY_MIDNIGHT('2026-09-21'), null),
    });
    old
      .prepare("UPDATE google_calendar_events SET start_date='2026-13-01', end_date='2026-13-02' WHERE record_id=?")
      .run(month13.id);
    old
      .prepare("UPDATE apple_calendar_events SET start_date='2026-02-30', end_date='2026-02-30' WHERE record_id=?")
      .run(feb30.id);
    for (const r of [month13, feb30, good]) indexed(old, r.id);
    old.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT 1 FROM schema_migrations WHERE version=47').get()).toBeTruthy();
      expect(db.prepare('SELECT timestamp FROM google_calendar_events WHERE record_id=?').pluck().get(month13.id)).toBe(
        NY_MIDNIGHT('2026-09-19'),
      );
      expect(
        db.prepare('SELECT end_date,timestamp FROM apple_calendar_events WHERE record_id=?').get(feb30.id),
      ).toEqual({ end_date: '2026-02-30', timestamp: 12345 });
      expect(db.prepare('SELECT timestamp FROM google_calendar_events WHERE record_id=?').pluck().get(good.id)).toBe(
        allDayKey('2026-09-21'),
      );
      const rag = db.prepare('SELECT record_id,all_day FROM rag_documents').all() as Array<{
        record_id: string;
        all_day: number;
      }>;
      expect(Object.fromEntries(rag.map((r) => [r.record_id, r.all_day]))).toEqual({
        [month13.id]: 0,
        [feb30.id]: 0,
        [good.id]: 1,
      });
    } finally {
      db.close();
    }
  });
});
