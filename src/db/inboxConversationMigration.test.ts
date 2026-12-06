import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyMigrations, MIGRATIONS, open, ProfileTooNewError, LATEST_SCHEMA_VERSION } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
it('adds only indexed mail-thread access to an owned older profile and refuses newer profiles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-inbox-indexes-')),
    path = join(dir, 'brief.db');
  let db = openAt(path, 67);
  try {
    seedRecord(db, 'gmail', 'held', {
      edit: (p) => {
        if (p.source === 'gmail') p.threadId = 'native-thread';
      },
    });
    const before = db.prepare('SELECT * FROM gmail_messages').all();
    const sources = db.prepare('SELECT * FROM source_records').all();
    // Up to 069 only: 070 adds Gmail columns of its own (inboxFiltersMigration.test.ts).
    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 69),
      ),
    ).toEqual([68, 69]);
    expect(db.prepare('SELECT * FROM gmail_messages').all()).toEqual(before);
    expect(db.prepare('SELECT * FROM source_records').all()).toEqual(sources);
    expect(
      db
        .prepare(
          'EXPLAIN QUERY PLAN SELECT record_id FROM gmail_messages WHERE account_id=? AND thread_id=? ORDER BY coalesce(timestamp,-8640000000000001) DESC,record_id DESC LIMIT 50',
        )
        .all('a', 'native-thread')
        .map((r) => (r as { detail: string }).detail)
        .join(' '),
    ).toContain('gmail_thread_history');
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='apple_mail_thread_history'").get()).toBeTruthy();
    db.prepare('INSERT INTO schema_migrations VALUES(?,0)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
