import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../index';
import { openAt } from '../testing/openAt';
import { ensureSourceAccount, setSourceEnabled } from './sourceAccounts';
import { finishSourceAccountDeletion } from './sourceRetention';
import {
  clearSetAside,
  dueSetAside,
  listSetAside,
  recordSetAside,
  restoreSetAside,
  SET_ASIDE_FIRST_WAIT_MS,
  SET_ASIDE_MAX_WAIT_MS,
  SET_ASIDE_PAGE_ROW_DAYS,
  SET_ASIDE_RETRY_LIMIT,
  setAsideCounts,
  setAsideKeys,
  setAsidePorts,
  setAsideWaitMs,
  setAsideWaitSql,
} from './sourceSetAside';

const HOUR = 3_600_000;
const CODE = 'outlook-mail-conversation-unavailable';

let db: Db;
let accountId: string;
beforeEach(() => {
  db = open(':memory:');
  accountId = ensureSourceAccount(db, 'gmail', 'set-aside@example.test').id;
  setSourceEnabled(db, accountId, true);
});
afterEach(() => {
  db.close();
});

const rows = () =>
  db
    .prepare('SELECT kind,item_key,tries,last_tried_at,next_try_at FROM source_set_aside_items ORDER BY kind,item_key')
    .all() as Array<{ kind: string; item_key: string; tries: number; last_tried_at: number; next_try_at: number }>;

// Value: protects=a set-aside item waits longer after each failure, is tried again for ever, survives a Disconnect that
// keeps the data, and goes with the account's data; fails_when=the wait does not double or stop at 24 h, a `page:` row
// fills the retry slots, a key reaches the list read, or a generation rise deletes the rows;
// why_new=make-source-imports-resilient 1.5 (D5, D6, Review Focus 3 and 4); seam=none
describe('sourceSetAside', () => {
  it('waits 1 h after the first failure, doubles the wait after each failure, and stops at 24 h', () => {
    expect(setAsideWaitMs(1)).toBe(SET_ASIDE_FIRST_WAIT_MS);
    expect(setAsideWaitMs(2)).toBe(2 * HOUR);
    expect(setAsideWaitMs(5)).toBe(16 * HOUR);
    expect(setAsideWaitMs(6)).toBe(SET_ASIDE_MAX_WAIT_MS);
    expect(setAsideWaitMs(40)).toBe(SET_ASIDE_MAX_WAIT_MS);
    expect(SET_ASIDE_RETRY_LIMIT).toBe(20);

    const item = { kind: 'thread', key: 't-1', code: CODE } as const;
    recordSetAside(db, accountId, [item], 1_000);
    expect(rows()).toEqual([
      { kind: 'thread', item_key: 't-1', tries: 1, last_tried_at: 1_000, next_try_at: 1_000 + HOUR },
    ]);
    recordSetAside(db, accountId, [item], 5_000);
    expect(rows()).toEqual([
      { kind: 'thread', item_key: 't-1', tries: 2, last_tried_at: 5_000, next_try_at: 5_000 + 2 * HOUR },
    ]);
    for (let i = 0; i < 10; i++) recordSetAside(db, accountId, [item], 9_000);
    expect(rows()[0]).toMatchObject({ tries: 12, next_try_at: 9_000 + SET_ASIDE_MAX_WAIT_MS });
    const first = db.prepare('SELECT first_failed_at FROM source_set_aside_items').get() as { first_failed_at: number };
    expect(first.first_failed_at).toBe(1_000);
  });

  it('deletes a row on restoreSetAside', () => {
    recordSetAside(
      db,
      accountId,
      [
        { kind: 'thread', key: 't-1', code: CODE },
        { kind: 'message', key: 'm-1', containerKey: 't-2', code: CODE },
      ],
      1_000,
    );
    restoreSetAside(db, accountId, [{ kind: 'thread', key: 't-1' }]);
    expect(rows().map((r) => r.item_key)).toEqual(['m-1']);
  });

  it('returns only due rows, oldest first, up to the limit, and never a page: row', () => {
    recordSetAside(db, accountId, [{ kind: 'message', key: 'late', code: CODE }], 3_000);
    recordSetAside(db, accountId, [{ kind: 'message', key: 'early', containerKey: 't-9', code: CODE }], 1_000);
    recordSetAside(db, accountId, [{ kind: 'message', key: 'middle', code: CODE }], 2_000);
    recordSetAside(db, accountId, [{ kind: 'message', key: 'page:abc:3', code: CODE }], 0);
    recordSetAside(db, accountId, [{ kind: 'message', key: 'not-yet', code: CODE }], 50 * HOUR);

    const now = 10 * HOUR;
    expect(dueSetAside(db, accountId, now, 20)).toEqual([
      { kind: 'message', key: 'early', containerKey: 't-9', code: CODE, tries: 1 },
      { kind: 'message', key: 'middle', code: CODE, tries: 1 },
      { kind: 'message', key: 'late', code: CODE, tries: 1 },
    ]);
    expect(dueSetAside(db, accountId, now, 2).map((i) => i.key)).toEqual(['early', 'middle']);
    expect(dueSetAside(db, accountId, 1_000, 20)).toEqual([]);
  });

  it('never fills the retry slots with page: rows (Review Focus 4)', () => {
    const pages = Array.from({ length: 25 }, (_, i) => ({ kind: 'message' as const, key: `page:d:${i}`, code: CODE }));
    recordSetAside(db, accountId, pages, 0);
    recordSetAside(db, accountId, [{ kind: 'message', key: 'real', code: CODE }], 1);
    expect(setAsidePorts(db, accountId, () => 10 * HOUR).dueSetAside(SET_ASIDE_RETRY_LIMIT)).toEqual([
      { kind: 'message', key: 'real', code: CODE, tries: 1 },
    ]);
  });

  it('counts by kind, page: rows included', () => {
    recordSetAside(
      db,
      accountId,
      [
        { kind: 'thread', key: 't-1', code: CODE },
        { kind: 'thread', key: 'page:d:0', code: CODE },
        { kind: 'folder', key: 'f-1', code: CODE },
      ],
      0,
    );
    expect(setAsideCounts(db, accountId, HOUR)).toEqual({ thread: 2, folder: 1 });
    expect(setAsideCounts(db, ensureSourceAccount(db, 'gmail', 'other@example.test').id, HOUR)).toEqual({});
  });

  it('lists kind, reason and times, with no key', () => {
    recordSetAside(db, accountId, [{ kind: 'thread', key: 'secret-key', containerKey: 'box', code: CODE }], 1_000);
    recordSetAside(db, accountId, [{ kind: 'message', key: 'page:d:0', code: CODE }], 2_000);
    const list = listSetAside(db, accountId, HOUR);
    expect(list).toEqual([
      { kind: 'thread', reasonCode: CODE, firstFailedAt: 1_000, nextTryAt: 1_000 + HOUR },
      { kind: 'message', reasonCode: CODE, firstFailedAt: 2_000, nextTryAt: null },
    ]);
    expect(JSON.stringify(list)).not.toContain('secret-key');
    expect(JSON.stringify(list)).not.toContain('box');
  });

  it('keeps the rows when setSourceEnabled raises the generation (Review Focus 3)', () => {
    recordSetAside(db, accountId, [{ kind: 'thread', key: 't-1', code: CODE }], 0);
    setSourceEnabled(db, accountId, false);
    setSourceEnabled(db, accountId, true);
    expect(rows().map((r) => r.item_key)).toEqual(['t-1']);
  });

  it('removes the rows on clearSetAside, for that account only', () => {
    const other = ensureSourceAccount(db, 'gmail', 'other@example.test').id;
    recordSetAside(db, accountId, [{ kind: 'thread', key: 't-1', code: CODE }], 0);
    recordSetAside(db, other, [{ kind: 'thread', key: 't-1', code: CODE }], 0);
    clearSetAside(db, accountId);
    expect(setAsideCounts(db, accountId)).toEqual({});
    expect(setAsideCounts(db, other)).toEqual({ thread: 1 });
  });

  it('removes the rows with the account data, which keeps the source_accounts row', () => {
    recordSetAside(db, accountId, [{ kind: 'thread', key: 't-1', code: CODE }], 0);
    setSourceEnabled(db, accountId, false);
    db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(accountId);
    finishSourceAccountDeletion(db, 'gmail', accountId);
    // The deletion keeps the account row, so the foreign key cascade does not remove the set-aside rows.
    expect(db.prepare('SELECT 1 FROM source_accounts WHERE id=?').get(accountId)).toBeDefined();
    expect(setAsideCounts(db, accountId)).toEqual({});
  });

  it('removes the rows when the account row is deleted', () => {
    recordSetAside(db, accountId, [{ kind: 'thread', key: 't-1', code: CODE }], 0);
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(accountId);
    expect(rows()).toEqual([]);
  });

  it('gives the same wait in SQL as in setAsideWaitMs', () => {
    for (let tries = 0; tries <= 40; tries++) {
      const sql = db.prepare(`SELECT ${setAsideWaitSql('?')} AS wait`).get(tries) as { wait: number };
      expect(sql.wait).toBe(setAsideWaitMs(tries));
    }
  });

  // Value: protects=a set-aside row with no usable id does not stay in the counts and the list for ever;
  // fails_when=a page: row older than 30 days is still counted, listed or kept, or a row with a real key goes;
  // why_new=make-source-imports-resilient 16.5 (D2); seam=none
  describe('page: rows after 30 days (16.5)', () => {
    const DAY = 86_400_000;
    const now = 100 * DAY;

    it('counts and lists a page: row of 29 days, and drops one of 31 days; a real key of 31 days stays', () => {
      recordSetAside(db, accountId, [{ kind: 'message', key: 'page:d:0', code: CODE }], now - 31 * DAY);
      recordSetAside(db, accountId, [{ kind: 'message', key: 'page:d:1', code: CODE }], now - 29 * DAY);
      recordSetAside(db, accountId, [{ kind: 'thread', key: 't-old', code: CODE }], now - 31 * DAY);
      expect(SET_ASIDE_PAGE_ROW_DAYS).toBe(30);
      expect(setAsideCounts(db, accountId, now)).toEqual({ message: 1, thread: 1 });
      expect(listSetAside(db, accountId, now).map((r) => [r.kind, r.firstFailedAt])).toEqual([
        ['thread', now - 31 * DAY],
        ['message', now - 29 * DAY],
      ]);

      // The next record of the account deletes the old page: row.
      recordSetAside(db, accountId, [{ kind: 'message', key: 'm-new', code: CODE }], now);
      expect(rows().map((r) => r.item_key)).toEqual(['m-new', 'page:d:1', 't-old']);
    });
  });

  // Value: protects=due items that a run cannot try now do not hold the 20 retry places at every check;
  // fails_when=the same stuck rows come back at each run and the other due rows never get a turn;
  // why_new=make-source-imports-resilient D6 (fair retry); seam=none
  describe('fair retry', () => {
    it('gives the 5 retryable rows a turn within 2 runs when 25 stuck rows are due before them', () => {
      const stuck = Array.from({ length: 25 }, (_, i) => ({
        kind: 'message' as const,
        key: `stuck-${String(i).padStart(2, '0')}`,
        code: CODE,
      }));
      recordSetAside(db, accountId, stuck, 0);
      const retryable = Array.from({ length: 5 }, (_, i) => ({ kind: 'message' as const, key: `ok-${i}`, code: CODE }));
      recordSetAside(db, accountId, retryable, 1_000);

      const now = 10 * HOUR;
      const got = new Set<string>();
      for (let run = 0; run < 2; run++) {
        const due = setAsidePorts(db, accountId, () => now + run).dueSetAside(SET_ASIDE_RETRY_LIMIT);
        expect(due.length).toBeLessThanOrEqual(SET_ASIDE_RETRY_LIMIT);
        // The connector reads the retryable rows again; it cannot read the stuck rows now, and writes nothing for them.
        const read = due.filter((item) => item.key.startsWith('ok-'));
        for (const item of read) got.add(item.key);
        restoreSetAside(db, accountId, read);
      }
      expect([...got].sort()).toEqual(['ok-0', 'ok-1', 'ok-2', 'ok-3', 'ok-4']);
    });

    it('moves the next try of a row that the port gives by its current wait, and keeps its tries', () => {
      recordSetAside(db, accountId, [{ kind: 'thread', key: 't-1', code: CODE }], 0);
      recordSetAside(db, accountId, [{ kind: 'thread', key: 't-1', code: CODE }], 1_000);
      const now = 10 * HOUR;
      expect(setAsidePorts(db, accountId, () => now).dueSetAside(SET_ASIDE_RETRY_LIMIT)).toHaveLength(1);
      expect(rows()).toEqual([
        { kind: 'thread', item_key: 't-1', tries: 2, last_tried_at: now, next_try_at: now + 2 * HOUR },
      ]);
      expect(setAsidePorts(db, accountId, () => now).dueSetAside(SET_ASIDE_RETRY_LIMIT)).toEqual([]);
      // A plain read changes nothing.
      expect(dueSetAside(db, accountId, now + 2 * HOUR, 20)).toHaveLength(1);
      expect(rows()[0]).toMatchObject({ last_tried_at: now, next_try_at: now + 2 * HOUR });
    });
  });

  // A test can hold a profile from before migration 107 and run a driver on it (make-source-imports-resilient 13.2).
  it('finds nothing due and no key on a profile from before migration 107, and does not throw', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-set-aside-106-'));
    const old = openAt(join(dir, 'brief.db'), 106);
    try {
      const id = ensureSourceAccount(old, 'apple-calendar', 'old@example.test').id;
      expect(dueSetAside(old, id, 0, SET_ASIDE_RETRY_LIMIT)).toEqual([]);
      expect(setAsideKeys(old, id, 'event')).toEqual(new Set());
    } finally {
      old.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
