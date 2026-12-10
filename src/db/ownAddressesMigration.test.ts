/** Migration 040 (add-multiple-google-accounts) on an owned temporary profile at 039. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, LATEST_SCHEMA_VERSION } from './index';
import { openAt } from './testing/openAt';
import { activateGmail } from './gmail/gmailAccounts';
import { activateGoogleCalendar } from './google/googleCalendarAccounts';
import { getSourceConnection } from './source/sourceAccounts';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("migration 040: the Contact projection's own-address set", () => {
  it('adds an empty table to a populated 039 profile and moves nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-040-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 39);
    const gmail = activateGmail(old, 'me@gmail.com', 0);
    const cal = activateGoogleCalendar(old, 'me@gmail.com');
    const before = (db: typeof old) => ({
      accounts: db.prepare('SELECT id, source, account_key FROM source_accounts ORDER BY id').all(),
      gmail: getSourceConnection(db, gmail.id),
      cal: getSourceConnection(db, cal.id),
    });
    const snapshot = before(old);
    old.close();
    const db = open(path);
    try {
      expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(40);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=40').get()).toEqual({ n: 1 });
      expect(db.prepare('SELECT count(*) n FROM contact_own_addresses').get()).toEqual({ n: 0 });
      // Migration 107 adds last_committed_at, null for a connection that has committed no page since.
      expect(before(db)).toEqual({
        ...snapshot,
        gmail: { ...snapshot.gmail, last_committed_at: null },
        cal: { ...snapshot.cal, last_committed_at: null },
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });
});
