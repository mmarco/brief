import { expect, it, vi } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { enqueueProjection } from '../source/sourceProjection';
import { stepContactProjection } from './contactProjection';
import { allDayKey } from '../../shared/web/allDayDate';
import { civilDateAt, zonedMidnightMs } from '../../shared/node/time';
import type { SourcePayload } from '../../source/contract';
import { listContactUpcomingEvents } from './contactUpcomingEvents';

const NOW = Date.parse('2026-03-08T16:00:00Z');
const ZONE = 'America/New_York';

function insert(db: Db, payload: SourcePayload, accountKey: string = payload.source): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, accountKey);
  const record: SourceRecord = {
    id: `${payload.source}:${accountKey}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}

function timed(
  db: Db,
  key: string,
  start: number,
  source: 'apple-calendar' | 'google-calendar' = 'google-calendar',
  account: string = source,
): SourceRecord {
  const payload = fixturePayload(key, source);
  if (payload.source !== source) throw Error('fixture');
  payload.timestamp = start;
  payload.start = { instant: start, date: null, timeZone: ZONE };
  payload.end = { instant: start + 60_000, date: null, timeZone: ZONE };
  return insert(db, payload, account);
}

function allDay(
  db: Db,
  key: string,
  date: string,
  source: 'apple-calendar' | 'google-calendar' = 'apple-calendar',
): SourceRecord {
  const payload = fixturePayload(key, source);
  if (payload.source !== source) throw Error('fixture');
  payload.allDay = true;
  payload.timestamp = allDayKey(date);
  payload.start = { instant: null, date, timeZone: ZONE };
  payload.end = { instant: null, date: null, timeZone: ZONE };
  return insert(db, payload);
}

async function contact(db: Db): Promise<string> {
  for (let n = 0; n < 35; n++) await stepContactProjection(db, 'US');
  const id = db
    .prepare("SELECT contact_id FROM contact_identities WHERE identity_value='a@example.test'")
    .pluck()
    .get();
  if (typeof id !== 'string') throw Error('missing Contact');
  return id;
}

it('keeps equal starts from separate accounts distinct and pages 61 events without duplicates', async () => {
  const db = open(':memory:');
  try {
    const ids = [
      timed(db, 'same', NOW, 'google-calendar', 'first').id,
      timed(db, 'same', NOW, 'google-calendar', 'second').id,
    ];
    for (let n = 0; n < 59; n++) timed(db, `later-${n}`, NOW + n + 1);
    const id = await contact(db);
    const prepared = vi.spyOn(db, 'prepare');
    const summary = listContactUpcomingEvents(db, id, { limit: 1, now: NOW, timeZone: ZONE });
    expect(summary.items).toHaveLength(1);
    const first = listContactUpcomingEvents(db, id, { limit: 50, now: NOW, timeZone: ZONE });
    const second = listContactUpcomingEvents(db, id, {
      limit: 50,
      now: NOW,
      timeZone: ZONE,
      cursor: first.nextCursor!,
    });
    const all = [...first.items, ...second.items];
    expect(first.items).toHaveLength(50);
    expect(second.items).toHaveLength(11);
    expect(second.nextCursor).toBeNull();
    expect(all.map((event) => event.recordId)).toHaveLength(new Set(all.map((event) => event.recordId)).size);
    expect(all.slice(0, 2).map((event) => event.recordId)).toEqual(ids.sort());
    expect(new Set(all.slice(0, 2).map((event) => event.accountId)).size).toBe(2);
    expect(all[0]).toMatchObject({ title: expect.any(String), attendeeParties: expect.any(Array) });
    expect(summary.items[0]?.recordId).toBe(first.items[0]?.recordId);
    const sql = prepared.mock.calls
      .map(([statement]) => statement)
      .filter((statement) => statement.includes('SELECT e.record_id'));
    prepared.mockRestore();
    expect(sql).toHaveLength(12);
    for (const statement of sql.slice(0, 4)) {
      expect(statement).toContain('LIMIT ?');
      expect(statement).toContain('source_participant_identifiers');
      const args = statement.includes('e.all_day=1') ? [id, '2026-03-08', 51] : [id, NOW, 51];
      const plan = db.prepare(`EXPLAIN QUERY PLAN ${statement}`).all(...args) as { detail: string }[];
      expect(plan.map((step) => step.detail).some((detail) => /^SCAN r\b/.test(detail))).toBe(false);
      expect(plan.map((step) => step.detail).some((detail) => /^SCAN e\b/.test(detail))).toBe(false);
    }
  } finally {
    db.close();
  }
});

it('includes cutoff equality and today all-day at DST, but excludes past and invalid starts', async () => {
  const db = open(':memory:');
  try {
    timed(db, 'past', NOW - 1);
    const equality = timed(db, 'equal', NOW);
    const today = allDay(db, 'today', '2026-03-08');
    allDay(db, 'yesterday', '2026-03-07');
    const invalid = allDay(db, 'invalid', '2026-03-09');
    db.prepare('UPDATE apple_calendar_events SET start_date=? WHERE record_id=?').run('2026-02-30', invalid.id);
    const id = await contact(db);
    expect(
      listContactUpcomingEvents(db, id, { limit: 50, now: NOW, timeZone: ZONE }).items.map((event) => event.recordId),
    ).toEqual([today.id, equality.id]);
    expect(invalid.id).toContain('invalid');
  } finally {
    db.close();
  }
});

it('keeps SQLite BINARY record order across equal-start cursor pages', async () => {
  const db = open(':memory:');
  try {
    for (const key of ['a', '~', 'A', '!']) timed(db, key, NOW);
    const id = await contact(db);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = listContactUpcomingEvents(db, id, {
        limit: 1,
        now: NOW,
        timeZone: ZONE,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items.map((event) => event.recordId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['!', 'A', 'a', '~'].map((key) => `google-calendar:google-calendar:${key}`));
  } finally {
    db.close();
  }
});

it('keeps today all-day events on later cursor pages at a DST cutoff', async () => {
  const db = open(':memory:');
  try {
    for (const key of ['A', 'B', 'C']) allDay(db, key, '2026-03-08');
    allDay(db, 'tomorrow', '2026-03-09');
    const id = await contact(db);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = listContactUpcomingEvents(db, id, {
        limit: 1,
        now: NOW,
        timeZone: ZONE,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items.map((event) => event.recordId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(['A', 'B', 'C', 'tomorrow'].map((key) => `apple-calendar:apple-calendar:${key}`));
  } finally {
    db.close();
  }
});

it('keeps the original timed cutoff after a today all-day summary', async () => {
  const db = open(':memory:');
  try {
    const today = allDay(db, 'today', '2026-03-08');
    timed(db, 'past-after-midnight', NOW - 60_000);
    const next = timed(db, 'next', NOW);
    const id = await contact(db);
    const summary = listContactUpcomingEvents(db, id, { limit: 1, now: NOW, timeZone: ZONE });
    expect(summary.items.map((event) => event.recordId)).toEqual([today.id]);
    expect(
      listContactUpcomingEvents(db, id, { limit: 1, now: NOW, timeZone: ZONE, cursor: summary.nextCursor! }).items,
    ).toMatchObject([{ recordId: next.id }]);
  } finally {
    db.close();
  }
});

it('pages a civil date whose Santiago midnight resolves into the previous day', async () => {
  const db = open(':memory:');
  try {
    const zone = 'America/Santiago';
    const gapStart = zonedMidnightMs('2026-09-06', zone);
    expect(civilDateAt(gapStart, zone)).toBe('2026-09-05');
    for (const key of ['A', 'B']) allDay(db, key, '2026-09-06');
    timed(db, 'after-gap', gapStart + 30 * 60_000);
    allDay(db, 'tomorrow', '2026-09-07');
    const id = await contact(db);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let n = 0; n < 5; n++) {
      const page = listContactUpcomingEvents(db, id, {
        limit: 1,
        now: gapStart - 60_000,
        timeZone: zone,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items.map((event) => event.recordId));
      cursor = page.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toEqual([
      'apple-calendar:apple-calendar:A',
      'apple-calendar:apple-calendar:B',
      'google-calendar:google-calendar:after-gap',
      'apple-calendar:apple-calendar:tomorrow',
    ]);
    expect(cursor).toBeNull();
  } finally {
    db.close();
  }
});

it('reports the held account label, phase and Apple error with each occurrence', async () => {
  const db = open(':memory:');
  try {
    const apple = timed(db, 'status', NOW, 'apple-calendar', 'exchange-calendar');
    const google = timed(db, 'fallback', NOW + 1, 'google-calendar', 'google-key');
    const id = await contact(db);
    db.prepare('UPDATE source_accounts SET label=? WHERE id=?').run('Work Exchange', apple.account_id);
    db.prepare("UPDATE source_connections SET phase='error' WHERE account_id=?").run(apple.account_id);
    db.prepare('INSERT OR REPLACE INTO apple_calendar_account_state(account_id,last_error) VALUES(?,?)').run(
      apple.account_id,
      'Calendar access unavailable',
    );
    expect(listContactUpcomingEvents(db, id, { limit: 50, now: NOW, timeZone: ZONE }).items).toMatchObject([
      {
        recordId: apple.id,
        accountLabel: 'Work Exchange',
        accountPhase: 'error',
        lastError: 'Calendar access unavailable',
      },
      { recordId: google.id, accountLabel: 'google-key', accountPhase: 'idle', lastError: null },
    ]);
  } finally {
    db.close();
  }
});

it('excludes out-of-range numeric times before the per-source limit', async () => {
  const db = open(':memory:');
  try {
    const invalidStart = timed(db, 'invalid-start', NOW);
    const invalidEnd = timed(db, 'invalid-end', NOW + 1);
    const valid = timed(db, 'valid', NOW + 2);
    db.prepare('UPDATE google_calendar_events SET start_ms=? WHERE record_id=?').run(9e18, invalidStart.id);
    db.prepare('UPDATE google_calendar_events SET end_ms=? WHERE record_id=?').run(9e18, invalidEnd.id);
    const id = await contact(db);
    expect(listContactUpcomingEvents(db, id, { limit: 1, now: NOW, timeZone: ZONE })).toMatchObject({
      items: [{ recordId: valid.id }],
      nextCursor: null,
    });
  } finally {
    db.close();
  }
});

it('refuses cursors from another Contact, cutoff or time zone', async () => {
  const db = open(':memory:');
  try {
    timed(db, 'first', NOW);
    timed(db, 'second', NOW + 1);
    const id = await contact(db);
    const cursor = listContactUpcomingEvents(db, id, { limit: 1, now: NOW, timeZone: ZONE }).nextCursor!;
    for (const [contactId, now, timeZone] of [
      [id, NOW + 1, ZONE],
      [id, NOW, 'UTC'],
      ['foreign', NOW, ZONE],
    ] as const)
      expect(() => listContactUpcomingEvents(db, contactId, { limit: 50, now, timeZone, cursor })).toThrow();
  } finally {
    db.close();
  }
});

it('resolves Contact redirects and includes every holder of a shared participant identity', async () => {
  const db = open(':memory:');
  try {
    const event = timed(db, 'shared', NOW);
    const primary = await contact(db);
    db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,?,?)').run(
      'second',
      'Second',
      NOW,
      NOW,
    );
    db.prepare(
      'INSERT INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES(?,?,?,1)',
    ).run('email', 'a@example.test', 'second');
    db.prepare('INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES(?,?,?)').run(
      'former-second',
      'second',
      NOW,
    );
    const options = { limit: 1, now: NOW, timeZone: ZONE } as const;
    expect(listContactUpcomingEvents(db, primary, options).items[0]?.recordId).toBe(event.id);
    expect(listContactUpcomingEvents(db, 'second', options).items[0]?.recordId).toBe(event.id);
    expect(listContactUpcomingEvents(db, 'former-second', options).items[0]?.recordId).toBe(event.id);
    db.prepare('UPDATE source_participant_identifiers SET self=1 WHERE record_id=?').run(event.id);
    expect(listContactUpcomingEvents(db, primary, options).items).toEqual([]);
  } finally {
    db.close();
  }
});

it('excludes canceled, removed, pending deletion and stale-revision occurrences while retaining disabled accounts', async () => {
  const db = open(':memory:');
  try {
    const kept = timed(db, 'kept', NOW, 'apple-calendar', 'kept');
    const canceled = timed(db, 'canceled', NOW + 1, 'google-calendar');
    const removed = timed(db, 'removed', NOW + 2, 'apple-calendar', 'removed');
    const stale = timed(db, 'stale', NOW + 3, 'google-calendar');
    const deleting = timed(db, 'deleting', NOW + 4, 'apple-calendar', 'deleting');
    const id = await contact(db);
    setSourceEnabled(db, kept.account_id, false);
    db.prepare("UPDATE google_calendar_events SET status='cancelled' WHERE record_id=?").run(canceled.id);
    db.prepare('UPDATE apple_calendar_events SET removed_at=? WHERE record_id=?').run(NOW, removed.id);
    db.prepare('UPDATE source_records SET revision=revision+1 WHERE id=?').run(stale.id);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(deleting.account_id);
    expect(listContactUpcomingEvents(db, id, { limit: 50, now: NOW, timeZone: ZONE }).items).toMatchObject([
      { recordId: kept.id, accountEnabled: false },
    ]);
  } finally {
    db.close();
  }
});
