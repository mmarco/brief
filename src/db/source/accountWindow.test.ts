import { describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { listSourceSyncSnapshots } from './sourceSyncStatus';
import { OLDEST_IN_WINDOW_SQL, oldestInWindow } from './accountWindow';

const DAY = 86_400_000;
const W = Date.UTC(2025, 9, 28);

function gmailWith(db: Db, at: number[]): string {
  let accountId = '';
  at.forEach((ms, i) => {
    const r = seedRecord(db, 'gmail', `m${i}`);
    accountId = r.account_id;
    db.prepare('UPDATE gmail_messages SET timestamp=? WHERE record_id=?').run(ms, r.id);
  });
  db.prepare("INSERT INTO gmail_cutover_state(account_id,phase,lower_bound) VALUES(?,'complete',?)").run(accountId, W);
  return accountId;
}

// Value: protects=the folded "back to {date}" names the oldest record held inside the import window, so one old record never claims coverage the window lacks (show-import-progress D4); fails_when=the read ignores the window start, runs for a windowless source, or invents a date; why_new=new read; seam=none
describe('oldestInWindow', () => {
  it('reads the oldest date at or after the window start', () => {
    const db = open(':memory:');
    const id = gmailWith(db, [W - DAY, W + 5 * DAY, W + 2 * DAY]);
    expect(oldestInWindow(db, 'gmail', id)).toBe(W + 2 * DAY);
    expect(listSourceSyncSnapshots(db, W).find((r) => r.accountId === id)?.oldestInWindow).toBe(W + 2 * DAY);
  });

  it('omits it for a source without a window', () => {
    const db = open(':memory:');
    const r = seedRecord(db, 'google-drive', 'f');
    expect(oldestInWindow(db, 'google-drive', r.account_id)).toBeUndefined();
    expect('oldestInWindow' in listSourceSyncSnapshots(db, W).find((s) => s.accountId === r.account_id)!).toBe(false);
  });

  it('omits it when nothing is inside the window', () => {
    const db = open(':memory:');
    const id = gmailWith(db, [W - DAY]);
    expect(oldestInWindow(db, 'gmail', id)).toBeUndefined();
  });

  it('omits it when the window start is not known yet', () => {
    const db = open(':memory:');
    const r = seedRecord(db, 'gmail', 'x');
    expect(oldestInWindow(db, 'gmail', r.account_id)).toBeUndefined();
  });

  it('uses an index', () => {
    const db = open(':memory:');
    for (const [source, sql] of Object.entries(OLDEST_IN_WINDOW_SQL)) {
      const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('a', 0) as { detail: string }[])
        .map((r) => r.detail)
        .join(' | ');
      expect({ source, plan }).toEqual({ source, plan: expect.stringMatching(/USING (COVERING )?INDEX/) });
    }
  });
});
