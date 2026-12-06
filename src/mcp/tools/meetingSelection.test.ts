import { expect, it, vi } from 'vitest';
import { open } from '../../db';
import { seedRecord, indexAll, withVec, fakeVec } from '../../db/rag/testing';
import { vecBlob } from '../../db/rag/schema';
import { recordsOfContacts } from '../../db/contacts/contactRelations';
import { stepContactProjection } from '../../db/contacts/contactProjection';
import { lexicalSearch, semanticSearch } from '../../db/rag/search';
import { listRecordsTool } from './listRecords';
import { calendarRange } from './calendarRange';
import { toolDeps } from './testing';
import type { MeetingSelection } from '../../shared/web/meetingSelection';

it('selects scoped representatives before page and keyword budgets and expands an explicit schedule', async () => {
  const db = withVec(open(':memory:'));
  try {
    const at = Date.parse('2026-12-04T18:00:00Z');
    const meetings: MeetingSelection = { at, zone: 'UTC', intent: 'upcoming', expand: false, from: at };
    for (let i = 0; i < 53; i++) {
      seedRecord(db, 'google-calendar', String(i), {
        edit(p) {
          if (p.source !== 'google-calendar') throw Error('fixture');
          p.timestamp = at + (i + 1) * 86400000;
          p.start = { instant: p.timestamp, date: null, timeZone: 'UTC' };
          p.end = { instant: p.timestamp + 3600000, date: null, timeZone: 'UTC' };
          p.title = i === 4 ? 'Budget exception' : 'Budget review';
          if (i < 52) {
            p.seriesId = 'budget';
            p.series = { state: 'unavailable' };
          }
          p.status = i === 0 ? 'cancelled' : 'confirmed';
        },
      });
    }
    seedRecord(db, 'apple-notes', 'budget', {
      edit(p) {
        p.title = 'Budget memo';
        p.body = 'Budget exception outcomes';
      },
    });
    await indexAll(db);
    const rows = db.prepare('SELECT id FROM rag_chunks').all() as { id: number }[];
    for (const row of rows)
      db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)').run(BigInt(row.id), vecBlob(fakeVec('budget')));
    const prepared = vi.spyOn(db, 'prepare');
    const vectorHits = semanticSearch(db, fakeVec('budget'), 50, { meetings });
    const statements = prepared.mock.calls.map(([sql]) => sql);
    prepared.mockRestore();
    expect(statements.some((sql) => sql.includes('embedding MATCH ? AND k=?'))).toBe(true);
    expect(
      statements.some(
        (sql) => sql.includes('ORDER BY distance LIMIT ?') && sql.includes('vec_distance_L2(v.embedding, ?) distance'),
      ),
    ).toBe(false);
    expect(new Set(vectorHits.map((h) => h.recordId))).toEqual(
      new Set(['google-calendar:1', 'google-calendar:52', 'apple-notes:budget']),
    );
    for (let i = 0; i < 20; i++) if (!(await stepContactProjection(db, 'US'))) break;
    const holders = db.prepare('SELECT DISTINCT contact_id FROM contact_identity_holders').all() as {
      contact_id: string;
    }[];
    expect(holders.length).toBeGreaterThan(0);
    const personal = recordsOfContacts(
      db,
      holders.map((h) => h.contact_id),
      50,
      { indexed: { meetings } },
    );
    expect(personal.map((p) => p.recordId).sort()).toEqual(['google-calendar:1', 'google-calendar:52']);
    const deps = { ...toolDeps(db), meetings, zone: 'UTC' };
    const list = await listRecordsTool(deps, { limit: 1, sources: ['google-calendar'] });
    if (!list.ok) throw Error(list.error);
    expect(list.sent).toHaveLength(1);
    const next = await listRecordsTool(deps, { limit: 1, cursor: String(list.data.nextCursor) });
    if (!next.ok) throw Error(next.error);
    expect(next.data.nextCursor).toBeNull();
    const scope = { meetings };
    // A later exception is the only nearest semantic match. Earlier copies share unrelated fixture vectors.
    db.prepare('UPDATE rag_vec SET embedding=? WHERE rowid IN (SELECT id FROM rag_chunks WHERE record_id=?)').run(
      vecBlob(fakeVec('travel')),
      'google-calendar:4',
    );
    expect(semanticSearch(db, fakeVec('travel'), 1, scope)[0]?.recordId).toBe('google-calendar:4');
    expect(new Set(lexicalSearch(db, 'budget', 50, scope).map((h) => h.recordId))).toEqual(
      new Set(['google-calendar:1', 'google-calendar:52', 'apple-notes:budget']),
    );
    expect(lexicalSearch(db, 'exception', 1, { ...scope, sources: ['google-calendar'] })[0]?.recordId).toBe(
      'google-calendar:4',
    );
    const args = { from: '2026-12-04', to: '2027-03-01' };
    const range = await calendarRange(deps, args);
    expect(range.ok && range.sent.length).toBe(2);
    const full = await calendarRange({ ...deps, meetings: { ...meetings, expand: true } }, args);
    expect(full.ok && full.sent.length).toBe(52);
    const past = await listRecordsTool(
      { ...deps, meetings: { at, zone: 'UTC', intent: 'past', to: at, expand: false } },
      { from: '2026-12-01' },
    );
    expect(past.ok && past.sent.length).toBe(0);
  } finally {
    db.close();
  }
});

it('keeps identities scoped to provider accounts and Google calendars when titles coincide', async () => {
  const db = open(':memory:');
  try {
    const at = Date.parse('2026-12-04T15:00Z');
    const meetings: MeetingSelection = { at, zone: 'America/New_York', intent: 'upcoming', expand: false, from: at };
    for (const [key, source, account, calendar, days, series] of [
      ['moved', 'google-calendar', 'work', 'A', 5, 'x'],
      ['nearest', 'google-calendar', 'work', 'A', 2, 'x'],
      ['other-calendar', 'google-calendar', 'work', 'B', 3, 'x'],
      ['other-account', 'google-calendar', 'other', 'A', 3, 'x'],
      ['one-off', 'google-calendar', 'work', 'A', 3, null],
      ['apple-first', 'apple-calendar', 'mac', 'A', 2, 'x'],
      ['apple-second', 'apple-calendar', 'mac', 'B', 3, 'x'],
    ] as const) {
      seedRecord(db, source, key, {
        accountKey: account,
        edit(p) {
          if (p.source !== 'apple-calendar' && p.source !== 'google-calendar') throw Error('fixture');
          p.title = 'Review';
          p.seriesId = series;
          p.series = series ? { state: 'unavailable' } : null;
          p.calendarId = calendar;
          p.timestamp = at + days * 86_400_000;
          p.start = { instant: p.timestamp, date: null, timeZone: 'UTC' };
          p.end = { instant: p.timestamp + 3600000, date: null, timeZone: 'UTC' };
        },
      });
    }
    await indexAll(db);
    const deps = { ...toolDeps(db), meetings };
    const page = await listRecordsTool(deps, { limit: 50 });
    if (!page.ok) throw Error(page.error);
    const rows = page.data.records as { id: string }[];
    expect(rows.map((row) => row.id).sort()).toEqual(
      [
        'google-calendar:nearest',
        'google-calendar:other-calendar',
        'google-calendar:other-account',
        'google-calendar:one-off',
        'apple-calendar:apple-first',
      ].sort(),
    );
    const first = await listRecordsTool(deps, { limit: 1 });
    if (!first.ok) throw Error(first.error);
    const later = await listRecordsTool(
      { ...deps, meetings: { ...meetings, at: at + 86400000 } },
      { cursor: String(first.data.nextCursor) },
    );
    expect(later.ok).toBe(false);
  } finally {
    db.close();
  }
});
