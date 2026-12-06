import { it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ensureSourceAccount, getSourceConnection } from './source/sourceAccounts';
import { openAt } from './testing/openAt';

// These profiles hold legacy Content, which 035 drops (and refuses to drop
// from an uncleaned profile), so both upgrades stop at 034.
it('adds 012–016 and 018 to populated historical SQL without translating data or touching cursor files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-upgrade-'));
  const path = join(dir, 'fixture.db');
  const cursor = join(dir, 'cursor.json');
  writeFileSync(cursor, '{"cursor":"keep"}');
  const old = new Database(path);
  old.pragma('foreign_keys=ON');
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at INTEGER NOT NULL)');
  const migrations = import.meta.glob('./migrations/*.sql', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;
  for (const [name, sql] of Object.entries(migrations).sort())
    if (Number(name.match(/\/(\d+)_/)?.[1]) < 12) old.exec(sql);
  old
    .prepare(
      "INSERT INTO content(id,source,context,timestamp,body,created_at,updated_at) VALUES('old','gmail','work',1,'original',1,1)",
    )
    .run();
  const before = old.prepare('SELECT * FROM content').all();
  old.close();
  let db = openAt(path, 34, (versions) =>
    expect(versions).toEqual([
      12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34,
    ]),
  );
  expect(db.prepare('SELECT * FROM content').all()).toEqual(before);
  expect(db.prepare('SELECT count(*) n FROM source_accounts').get()).toEqual({ n: 0 });
  const account = ensureSourceAccount(db, 'gmail', 'local');
  expect(getSourceConnection(db, account.id).enabled).toBe(0);
  db.close();
  db = openAt(path, 34, () => {
    throw Error('migration repeated');
  });
  expect(db.prepare('SELECT * FROM content').all()).toEqual(before);
  db.close();
  expect(readFileSync(cursor, 'utf8')).toBe('{"cursor":"keep"}');
  rmSync(dir, { recursive: true, force: true });
});

it('adds 015 to an Apple Mail-era profile: legacy iMessage rows, credentials and cursors stay, nothing enables, and a pending Gmail deletion is journaled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-upgrade-015-'));
  const path = join(dir, 'fixture.db');
  const files = {
    cursor: join(dir, 'imessage-backfill.json'),
    config: join(dir, 'imessage-config.json'),
    tokens: join(dir, 'gmail-tokens.bin'),
  };
  writeFileSync(files.cursor, '{"chatTips":{"1":"2026-05-10T13:01:00.000Z"}}');
  writeFileSync(files.config, '{"backfillDays":730}');
  writeFileSync(files.tokens, 'encrypted');
  const old = new Database(path);
  old.pragma('foreign_keys=ON');
  old.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at INTEGER NOT NULL)');
  const migrations = import.meta.glob('./migrations/*.sql', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;
  for (const [name, sql] of Object.entries(migrations).sort())
    if (Number(name.match(/\/(\d+)_/)?.[1]) < 15) old.exec(sql);
  old
    .prepare(
      "INSERT INTO content(id,source,context,timestamp,body,created_at,updated_at) VALUES('imessage:FX-1','imessage','personal',1,'legacy text',1,1)",
    )
    .run();
  old.prepare('INSERT INTO gmail_disconnect_pending VALUES(1)').run();
  const before = old.prepare('SELECT * FROM content').all();
  old.close();
  const db = openAt(path, 34, (versions) =>
    expect(versions).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34]),
  );
  try {
    expect(db.prepare('SELECT * FROM content').all()).toEqual(before);
    expect(db.prepare('SELECT source FROM source_legacy_cleanup').all()).toEqual([{ source: 'gmail' }]);
    expect(db.prepare('SELECT count(*) n FROM gmail_disconnect_pending').get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='imessage'").get()).toEqual({ n: 0 });
    const account = ensureSourceAccount(db, 'imessage', 'messages-store:/Users/me/Library/Messages/chat.db');
    expect(getSourceConnection(db, account.id).enabled).toBe(0);
    for (const table of ['imessage_messages', 'imessage_chats', 'imessage_attachment_copies', 'imessage_cutover_state'])
      expect(db.prepare(`SELECT count(*) n FROM ${table}`).get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
  expect(readFileSync(files.cursor, 'utf8')).toContain('chatTips');
  expect(readFileSync(files.config, 'utf8')).toBe('{"backfillDays":730}');
  expect(readFileSync(files.tokens, 'utf8')).toBe('encrypted');
  rmSync(dir, { recursive: true, force: true });
});
