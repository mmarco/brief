import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyMigrations, MIGRATIONS, open, ProfileTooNewError, LATEST_SCHEMA_VERSION } from './index';
import { openAt } from './testing/openAt';

it('adds attention without replacing user choices, source data or durable profiles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-attention-migrate-')),
    path = join(dir, 'brief.db');
  let db = openAt(path, 66);
  try {
    db.prepare("UPDATE contact_priority_defaults SET everyone_level='quiet',services_level='forward'").run();
    db.prepare(
      "INSERT INTO contact_profiles(local_id,name,origin,created_at,updated_at) VALUES('p','Ana','created',1,1)",
    ).run();
    db.prepare("INSERT INTO contact_groups VALUES('g','Friends','friends',0,'quiet',1,1)").run();
    const sources = db.prepare('SELECT * FROM source_records').all();
    expect(applyMigrations(db, MIGRATIONS)).toEqual([
      67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94,
      95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118,
      119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
    ]);
    expect(
      db.prepare('SELECT everyone_level,services_level,favorites_attention FROM contact_priority_defaults').get(),
    ).toEqual({ everyone_level: 'quiet', services_level: 'forward', favorites_attention: 'always' });
    expect(db.prepare('SELECT name,attention_override FROM contact_profiles').get()).toEqual({
      name: 'Ana',
      attention_override: null,
    });
    expect(db.prepare('SELECT level FROM contact_groups').pluck().get()).toBe('quiet');
    expect(db.prepare('SELECT * FROM source_records').all()).toEqual(sources);
    expect(db.prepare('SELECT type,level FROM inbox_message_attention ORDER BY type').all()).toEqual([
      { type: 'broadcasts', level: 'never' },
      { type: 'cc', level: 'never' },
      { type: 'direct', level: 'always' },
      { type: 'group', level: 'priorities' },
      { type: 'mentions', level: 'always' },
      { type: 'replies', level: 'priorities' },
    ]);
    db.prepare("UPDATE inbox_message_attention SET level='always' WHERE type='cc'").run();
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    expect(db.prepare("SELECT level FROM inbox_message_attention WHERE type='cc'").pluck().get()).toBe('always');
    db.close();
    db = open(path);
    // 071's legacy known-by-user backfill changes the Contact policy once more.
    expect(db.prepare('SELECT revision FROM inbox_attention_policy').pluck().get()).toBe(2);
    db.prepare('INSERT INTO schema_migrations VALUES(?,0)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
