import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from './index';
import { MalformedCursorError } from './_cursor';
import { ContactNotFoundError, listRecords } from './recordListing';
import { mergeContacts } from './contacts/contactDecisions';
import { indexAll, seedRecord } from './rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { projectionStatus } from './source/sourceProjection';
import type { SourcePayload } from '../source/contract';
import { allDayKey } from '../shared/web/allDayDate';
import { allDayKeyBounds, zonedMidnightMs } from '../shared/node/time';

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

/** Sets every timestamp field a fixture payload has, so each reader agrees. */
const at = (ms: number) => (p: SourcePayload) => {
  const any = p as unknown as Record<string, unknown>;
  for (const key of ['timestamp', 'sentAt', 'receivedAt', 'createdAt', 'modifiedAt']) if (key in any) any[key] = ms;
};

/** Instant bounds paired with the all-day keys they select, as the tools resolve them (here in New York). */
const bounds = (b: { from?: number; to?: number }) => {
  const keys = allDayKeyBounds(b, 'America/New_York');
  return {
    ...b,
    ...(keys.from !== undefined ? { allDayFrom: keys.from } : {}),
    ...(keys.to !== undefined ? { allDayTo: keys.to } : {}),
  };
};

/** An all-day occurrence from `start` to the exclusive `end`, ordered by its date key. */
const allDayOn = (start: string, end: string) => (p: SourcePayload) => {
  if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') return;
  p.allDay = true;
  if (p.source === 'apple-calendar') p.floating = false;
  p.start = { instant: null, date: start, timeZone: null };
  p.end = { instant: null, date: end, timeZone: null };
  p.timestamp = allDayKey(start);
};

async function drainContacts(): Promise<void> {
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
}

describe('listRecords', () => {
  it('filters source-reported images without including a sticker or unknown-media Content', async () => {
    for (const [key, kind] of [
      ['photo', 'image'],
      ['sticker', 'sticker'],
    ] as const) {
      seedRecord(db, 'whatsapp', key, {
        edit: (p) => {
          if (p.source === 'whatsapp')
            p.attachments = [
              {
                key: 'media',
                mediaType: kind,
                mimeType: kind === 'sticker' ? 'image/webp' : 'image/jpeg',
                filename: null,
                size: 4,
                caption: null,
                downloadable: true,
                unavailableAt: null,
              },
            ];
        },
      });
    }
    seedRecord(db, 'apple-notes', 'plain');
    await indexAll(db);
    expect(listRecords(db, { limit: 50, mediaKind: 'image' }).records.map((r) => r.recordId)).toEqual([
      'whatsapp:photo',
    ]);
    expect(listRecords(db, { limit: 50, mediaKind: 'sticker' }).records.map((r) => r.recordId)).toEqual([
      'whatsapp:sticker',
    ]);
  });
  it('lists newest first, filters by source and bounds, and pages without repeats', async () => {
    for (let i = 1; i <= 5; i++) seedRecord(db, 'apple-notes', `n${i}`, { edit: at(i * 1000) });
    seedRecord(db, 'gmail', 'm1', { edit: at(3500) });
    await indexAll(db);

    const all = listRecords(db, { limit: 50 }).records.map((r) => r.recordId);
    expect(all).toEqual([
      'apple-notes:n5',
      'apple-notes:n4',
      'gmail:m1',
      'apple-notes:n3',
      'apple-notes:n2',
      'apple-notes:n1',
    ]);

    expect(listRecords(db, { sources: ['gmail'], limit: 50 }).records.map((r) => r.recordId)).toEqual(['gmail:m1']);
    expect(listRecords(db, { ...bounds({ from: 2000, to: 4000 }), limit: 50 }).records.map((r) => r.recordId)).toEqual([
      'gmail:m1',
      'apple-notes:n3',
      'apple-notes:n2',
    ]);

    const first = listRecords(db, { limit: 4 });
    expect(first.nextCursor).not.toBeNull();
    const second = listRecords(db, { limit: 4, cursor: first.nextCursor! });
    expect([...first.records, ...second.records].map((r) => r.recordId)).toEqual(all);
    expect(second.nextCursor).toBeNull();

    const note = first.records[0]!;
    expect(note).toMatchObject({ source: 'apple-notes', context: 'work', bodyStatus: 'ok', timestamp: 5000 });
    expect(note.snippet.length).toBeGreaterThan(0);
  });

  it('keeps undated records last without bounds, excludes them with bounds, and pages through them', async () => {
    seedRecord(db, 'apple-notes', 'dated', { edit: at(1000) });
    const undatedCard = (p: SourcePayload) => {
      (p as unknown as Record<string, unknown>).timestamp = null;
    };
    seedRecord(db, 'apple-contacts', 'a', { edit: undatedCard });
    seedRecord(db, 'apple-contacts', 'b', { edit: undatedCard });
    await indexAll(db);
    const undated = db.prepare('SELECT count(*) n FROM rag_documents WHERE timestamp IS NULL').get() as { n: number };
    expect(undated.n).toBe(2);

    const p1 = listRecords(db, { limit: 2 });
    const p2 = listRecords(db, { limit: 2, cursor: p1.nextCursor! });
    expect([...p1.records, ...p2.records].map((r) => r.recordId)).toEqual([
      'apple-notes:dated',
      'apple-contacts:a',
      'apple-contacts:b',
    ]);
    expect(listRecords(db, { ...bounds({ from: 0 }), limit: 50 }).records.map((r) => r.recordId)).toEqual([
      'apple-notes:dated',
    ]);
  });

  it('hides records of an account being deleted and records at a stale revision', async () => {
    const kept = seedRecord(db, 'apple-notes', 'kept', { edit: at(1000) });
    const gone = seedRecord(db, 'gmail', 'gone', { edit: at(2000) });
    await indexAll(db);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(gone.account_id);
    expect(listRecords(db, { limit: 50 }).records.map((r) => r.recordId)).toEqual([kept.id]);
    db.prepare('UPDATE source_records SET revision=2 WHERE id=?').run(kept.id);
    expect(listRecords(db, { limit: 50 }).records).toEqual([]);
  });

  it('filters by a Contact and role', async () => {
    await stepContactProjection(db, 'US'); // creates the Contacts projection target, as boot does
    const email = 'ana@example.test';
    seedRecord(db, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source === 'apple-contacts') {
          p.displayName = 'Ana';
          p.identifiers = [{ kind: 'email', label: 'work', value: email, normalizedValue: email }];
        }
      },
    });
    seedRecord(db, 'gmail', 'from-ana', {
      edit: (p) => {
        at(2000)(p);
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: email }];
      },
    });
    seedRecord(db, 'gmail', 'to-ana', {
      edit: (p) => {
        at(1000)(p);
        if (p.source === 'gmail') p.participants = [{ role: 'to', kind: 'email', value: email }];
      },
    });
    seedRecord(db, 'gmail', 'other', { edit: at(3000) });
    await indexAll(db);
    await drainContacts();
    const contactId = (db.prepare('SELECT contact_id FROM contact_source_cards').get() as { contact_id: string })
      .contact_id;

    const ids = (role?: 'sender' | 'recipient' | 'any') =>
      listRecords(db, { participant: { contactId, ...(role ? { role } : {}) }, limit: 50 }).records.map(
        (r) => r.recordId,
      );
    expect(ids('sender')).toEqual(['gmail:from-ana']);
    expect(ids('recipient')).toEqual(['gmail:to-ana']);
    expect(ids()).toEqual(['gmail:from-ana', 'gmail:to-ana']);
    expect(ids('any')).toEqual(['gmail:from-ana', 'gmail:to-ana']);
  });

  it('filters by a Contact with no card, follows a merge redirect and refuses an unknown Contact', async () => {
    await stepContactProjection(db, 'US');
    const sender = (key: string, email: string, ms: number) =>
      seedRecord(db, 'gmail', key, {
        edit: (p) => {
          at(ms)(p);
          if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: email }];
        },
      });
    sender('from-bob', 'bob@example.test', 2000);
    sender('from-bobby', 'bobby@home.test', 1000);
    await indexAll(db);
    await drainContacts();
    const contactOf = (value: string) =>
      (
        db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').get(value) as {
          contact_id: string;
        }
      ).contact_id;
    const bob = contactOf('bob@example.test'),
      bobby = contactOf('bobby@home.test');
    const ids = (contactId: string, role?: 'sender' | 'recipient') =>
      listRecords(db, { participant: { contactId, ...(role ? { role } : {}) }, limit: 50 }).records.map(
        (r) => r.recordId,
      );

    expect(ids(bob)).toEqual(['gmail:from-bob']);
    expect(ids(bob, 'recipient')).toEqual([]);
    const survivor = mergeContacts(db, bob, bobby, 5000);
    const gone = survivor === bob ? bobby : bob;
    expect(ids(survivor)).toEqual(['gmail:from-bob', 'gmail:from-bobby']);
    expect(ids(gone)).toEqual(['gmail:from-bob', 'gmail:from-bobby']);
    expect(() => listRecords(db, { participant: { contactId: 'nobody' }, limit: 5 })).toThrow(ContactNotFoundError);
  });

  it('refuses a cursor it did not issue', () => {
    expect(() => listRecords(db, { limit: 5, cursor: 'nonsense' })).toThrow(MalformedCursorError);
    expect(() => listRecords(db, { limit: 5, cursor: '-7|x' })).toThrow(MalformedCursorError);
  });

  it('marks all-day records, whose timestamp is a date key', async () => {
    seedRecord(db, 'apple-calendar', 'holiday', { edit: allDayOn('2026-10-03', '2026-10-04') });
    seedRecord(db, 'apple-calendar', 'meeting', { edit: at(Date.parse('2026-10-03T15:00:00Z')) });
    await indexAll(db);
    expect(listRecords(db, { limit: 50 }).records.map((r) => [r.recordId, r.allDay, r.timestamp])).toEqual([
      ['apple-calendar:meeting', false, Date.parse('2026-10-03T15:00:00Z')],
      ['apple-calendar:holiday', true, allDayKey('2026-10-03')],
    ]);
  });

  it('bounds all-day records by their start date, with and without a Contact, in America/New_York', async () => {
    await stepContactProjection(db, 'US');
    // The fixture occurrence's organizer is a@example.test, so each one belongs to that person.
    seedRecord(db, 'apple-calendar', 'oct3', { edit: allDayOn('2026-10-03', '2026-10-04') });
    seedRecord(db, 'google-calendar', 'three-days', { edit: allDayOn('2026-10-03', '2026-10-06') });
    await indexAll(db);
    await drainContacts();
    const contactId = db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='a@example.test'")
      .pluck()
      .get() as string;
    const local = (date: string) => zonedMidnightMs(date, 'America/New_York');
    for (const participant of [undefined, { contactId }]) {
      const ids = (from: string, to: string) =>
        listRecords(db, {
          ...bounds({ from: local(from), to: local(to) }),
          ...(participant ? { participant } : {}),
          limit: 50,
        })
          .records.map((r) => r.recordId)
          .sort();
      expect(ids('2026-10-03', '2026-10-04'), JSON.stringify(participant)).toEqual([
        'apple-calendar:oct3',
        'google-calendar:three-days',
      ]);
      expect(ids('2026-10-02', '2026-10-03')).toEqual([]);
      // Start date only: the three-day event does not match the 4th.
      expect(ids('2026-10-04', '2026-10-05')).toEqual([]);
    }
    // A lone upper bound: everything starting before local midnight of the 4th.
    expect(
      listRecords(db, { ...bounds({ to: local('2026-10-04') }), limit: 50 })
        .records.map((r) => r.recordId)
        .sort(),
    ).toEqual(['apple-calendar:oct3', 'google-calendar:three-days']);
    expect(listRecords(db, { ...bounds({ to: local('2026-10-03') }), limit: 50 }).records).toEqual([]);
  });

  it('pages across all-day and timed records without repeats or gaps', async () => {
    const dates = ['2026-10-01', '2026-10-02', '2026-10-03'];
    dates.forEach((d, i) => seedRecord(db, 'apple-calendar', `day${i}`, { edit: allDayOn(d, `2026-10-0${i + 2}`) }));
    // Timed records in between, including one at the very same instant as a date key.
    seedRecord(db, 'apple-notes', 'same', { edit: at(allDayKey('2026-10-02')) });
    seedRecord(db, 'apple-notes', 'noon2', { edit: at(Date.parse('2026-10-02T16:00:00Z')) });
    seedRecord(db, 'apple-notes', 'noon3', { edit: at(Date.parse('2026-10-03T16:00:00Z')) });
    await indexAll(db);
    const all = listRecords(db, { limit: 50 }).records.map((r) => r.recordId);
    expect(all).toHaveLength(6);
    const paged: string[] = [];
    let cursor: string | undefined;
    do {
      const page = listRecords(db, { limit: 2, ...(cursor ? { cursor } : {}) });
      paged.push(...page.records.map((r) => r.recordId));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(paged).toEqual(all);
  });
});
