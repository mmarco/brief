import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from './index';
import { indexAll, seedRecord } from './rag/testing';
import { countRecords } from './recordCounts';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { projectionStatus } from './source/sourceProjection';
import { allDayKey } from '../shared/web/allDayDate';
import { ContactNotFoundError } from './recordListing';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

const LISBON = 'Europe/Lisbon';
const from = (sender: string, name: string, at: number, key: string) =>
  seedRecord(db, 'gmail', key, {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.timestamp = at;
      p.participants = [{ role: 'sender', kind: 'email', value: sender, name }];
    },
  });

async function settle(): Promise<void> {
  await indexAll(db);
  await stepContactProjection(db, 'US');
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}

describe('countRecords (broaden-ask-tools)', () => {
  it('counts by counterpart Contact, most frequent first, with names, kinds and a group without a Contact', async () => {
    for (let i = 0; i < 3; i++) from('ana@work.test', 'Ana Costa', 1000 + i, `ana-${i}`);
    from('bob@work.test', 'Bob Lee', 2000, 'bob');
    seedRecord(db, 'apple-notes', 'note');
    await settle();
    const out = countRecords(db, {}, 'contact', 20, LISBON);
    expect(out.total).toBe(5);
    const named = out.groups.filter((g) => g.key !== null).map((g) => [g.name, g.count, g.kind]);
    expect(named).toEqual([
      ['ana@work.test', 3, 'person'],
      ['bob@work.test', 1, 'person'],
    ]);
    expect(out.groups.at(-1)).toEqual({ key: null, count: 1 });
    expect(countRecords(db, { sources: ['gmail'] }, 'contact', 1, LISBON)).toMatchObject({
      total: 4,
      groups: [{ name: 'ana@work.test', count: 3 }],
      groupsNotShown: 1,
    });
  });

  it('counts by source and account, largest first', async () => {
    for (let i = 0; i < 2; i++) seedRecord(db, 'gmail', `g${i}`);
    seedRecord(db, 'whatsapp', 'w');
    await settle();
    expect(countRecords(db, {}, 'source', 20, LISBON).groups).toEqual([
      { key: 'gmail', count: 2 },
      { key: 'whatsapp', count: 1 },
    ]);
    expect(countRecords(db, {}, 'account', 20, LISBON).groups.map((g) => [g.name, g.count])).toEqual([
      ['gmail', 2],
      ['whatsapp', 1],
    ]);
  });

  it('buckets local days, Monday weeks and months in the given zone across a DST change, all-day records by their date', async () => {
    // Lisbon leaves summer time on 2026-10-25 (01:00 UTC). 23:30 UTC on the 25th is 23:30 local (UTC+0), the 25th;
    // 23:30 UTC on the 24th is 00:30 local on the 25th (UTC+1).
    seedRecord(db, 'gmail', 'a', {
      edit: (p) => {
        p.timestamp = Date.parse('2026-10-24T23:30:00Z');
      },
    });
    seedRecord(db, 'gmail', 'b', {
      edit: (p) => {
        p.timestamp = Date.parse('2026-10-25T23:30:00Z');
      },
    });
    seedRecord(db, 'gmail', 'c', {
      edit: (p) => {
        p.timestamp = Date.parse('2026-10-26T09:00:00Z');
      },
    });
    seedRecord(db, 'gmail', 'd', {
      edit: (p) => {
        p.timestamp = Date.parse('2026-09-30T12:00:00Z');
      },
    });
    seedRecord(db, 'google-calendar', 'allday', {
      edit: (p) => {
        if (p.source === 'google-calendar') {
          p.allDay = true;
          p.start = { instant: null, date: '2026-10-26', timeZone: null };
          p.end = { instant: null, date: '2026-10-27', timeZone: null };
          p.timestamp = allDayKey('2026-10-26');
        }
      },
    });
    await settle();
    expect(countRecords(db, {}, 'day', 20, LISBON).groups).toEqual([
      { key: '2026-10-26', count: 2 },
      { key: '2026-10-25', count: 2 },
      { key: '2026-09-30', count: 1 },
    ]);
    expect(countRecords(db, {}, 'week', 20, LISBON).groups).toEqual([
      { key: '2026-10-26', count: 2 },
      { key: '2026-10-19', count: 2 },
      { key: '2026-09-28', count: 1 },
    ]);
    expect(countRecords(db, {}, 'month', 20, LISBON).groups).toEqual([
      { key: '2026-10', count: 4 },
      { key: '2026-09', count: 1 },
    ]);
  });

  it('counts a record dated outside any calendar date in the total but in no period (an Apple Note dated year 1)', async () => {
    seedRecord(db, 'apple-notes', 'year-one', {
      edit: (p) => {
        p.timestamp = -62135769600000;
        if (p.source === 'apple-notes') {
          p.createdAt = -62135769600000;
          p.modifiedAt = -62135769600000;
        }
      },
    });
    seedRecord(db, 'gmail', 'normal', {
      edit: (p) => {
        p.timestamp = Date.parse('2026-09-30T12:00:00Z');
      },
    });
    await settle();
    for (const groupBy of ['day', 'week', 'month'] as const) {
      const out = countRecords(db, {}, groupBy, 20, LISBON);
      expect(out.total, groupBy).toBe(2);
      expect(
        out.groups.map((g) => g.count),
        groupBy,
      ).toEqual([1]);
    }
  });

  it('counts by thread with names, and none of an account being deleted', async () => {
    for (let i = 0; i < 2; i++)
      seedRecord(db, 'gmail', `t${i}`, {
        edit: (p) => {
          if (p.source === 'gmail') {
            p.threadId = 'x';
            p.title = 'Offsite';
          }
        },
      });
    const loose = seedRecord(db, 'gmail', 'loose');
    await settle();
    expect(countRecords(db, {}, 'thread', 20, LISBON).groups).toEqual([
      { key: expect.stringMatching(/^t:/), count: 2, name: 'Offsite', nameRecordId: expect.any(String), kind: 'mail' },
      { key: null, count: 1 },
    ]);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(loose.account_id);
    expect(countRecords(db, {}, 'source', 20, LISBON)).toEqual({
      total: 0,
      deletedAtSource: 0,
      groups: [],
      groupsNotShown: 0,
    });
  });

  it('refuses an unknown Contact in the scope', () => {
    expect(() => countRecords(db, { participant: { contactId: 'nobody' } }, 'source', 20, LISBON)).toThrow(
      ContactNotFoundError,
    );
  });
});
