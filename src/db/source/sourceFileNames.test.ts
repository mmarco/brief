import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, MIGRATIONS, applyMigrations } from '../index';
import { reserveFileName, retireFileName } from './sourceFileNames';
const now = Date.parse('2026-09-27T18:35:59Z');
it('allocates independent namespaces, freezes local minute and fences reuse', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-names-db-'));
  const db = open(join(dir, 'db')),
    other = open(join(dir, 'db'));
  const reserve = (
    connection: typeof db,
    id: string,
    token: string,
    blocked = false,
    clock = now,
    zone = 'America/New_York',
    account = 'account',
  ) =>
    reserveFileName(
      connection,
      'gmail',
      account,
      id,
      'fingerprint',
      'report.pdf',
      null,
      token,
      1,
      2,
      () => blocked,
      clock,
      zone,
    );
  try {
    expect(reserve(db, 'a'.repeat(64), 'one').basename).toBe('report.pdf');
    const duplicate = reserve(other, 'b'.repeat(64), 'two');
    expect(duplicate.basename).toBe('report (2026-09-27 14-35).pdf');
    expect(reserve(db, 'c'.repeat(64), 'three').basename).toBe('report (2026-09-27 14-35 cccccccc).pdf');
    expect(reserve(db, 'd'.repeat(64), 'four', false, now, 'America/New_York', 'other-account').basename).toBe(
      'report.pdf',
    );
    expect(() => reserve(other, 'b'.repeat(64), 'replacement', true)).toThrow('file-name-busy');
    db.prepare(
      "INSERT INTO source_file_relocations(id,source,account_id,attachment_id,fingerprint,revision,generation,connection_generation,old_path,new_path,digest,byte_count,phase) VALUES('two','gmail','account',?,'fingerprint',1,1,1,'account/legacy',?,'digest',1,'prepared')",
    ).run('b'.repeat(64), 'account/' + duplicate.basename);
    expect(() => reserve(other, 'b'.repeat(64), 'replacement')).toThrow('file-name-busy');
    db.prepare("DELETE FROM source_file_relocations WHERE id='two'").run();
    expect(reserve(other, 'b'.repeat(64), 'replacement', false, now + 60000, 'Asia/Tokyo').basename).toBe(
      duplicate.basename,
    );
    const retired = reserve(db, 'e'.repeat(64), 'five');
    retireFileName(db, retired);
    expect(reserve(other, 'e'.repeat(64), 'six', false, now + 3600000, 'Asia/Tokyo').minute).toBe('2026-09-27 14-35');
    expect(() =>
      reserveFileName(
        db,
        'gmail',
        'account',
        'f'.repeat(64),
        'other',
        'report.pdf',
        now,
        'blocked',
        1,
        2,
        () => true,
        now,
        'UTC',
      ),
    ).toThrow('file-name-conflict');
  } finally {
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
it('adds ownership journals without rewriting existing rows and stamps the migration', () => {
  const db = open(':memory:');
  try {
    db.exec(
      'DROP TABLE source_file_relocations; DROP TABLE source_file_names; DELETE FROM schema_migrations WHERE version IN (45,46);',
    );
    for (const prefix of ['gmail', 'apple_mail', 'imessage', 'whatsapp']) {
      db.exec(`DROP INDEX ${prefix}_files_path; DROP INDEX ${prefix}_files_temp; DROP INDEX ${prefix}_cleanup_path;
    ALTER TABLE ${prefix}_file_cleanup DROP COLUMN expected_device;
    ALTER TABLE ${prefix}_file_cleanup DROP COLUMN expected_inode;`);
    }
    db.prepare(
      "INSERT INTO gmail_file_cleanup(id,account_id,relative_path) VALUES('upgrade','account','account/legacy')",
    ).run();
    const before = db.prepare('SELECT * FROM source_kinds ORDER BY source').all();
    applyMigrations(db, MIGRATIONS);
    expect(db.prepare('SELECT * FROM source_kinds ORDER BY source').all()).toEqual(before);
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=45').get()).toEqual({ version: 45 });
    expect(db.prepare('PRAGMA foreign_key_list(source_file_names)').all()).toEqual([]);
    expect(db.prepare('PRAGMA foreign_key_list(source_file_relocations)').all()).toEqual([]);
    expect(
      db.prepare('SELECT expected_device,expected_inode FROM gmail_file_cleanup WHERE id=?').get('upgrade'),
    ).toEqual({ expected_device: null, expected_inode: null });
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=46').get()).toEqual({ version: 46 });
    for (const prefix of ['gmail', 'apple_mail', 'imessage', 'whatsapp']) {
      const table = prefix === 'imessage' ? 'imessage_attachment_copies' : prefix + '_attachment_downloads';
      const use = db
        .prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM ${table} WHERE relative_path=? OR temp_path=? LIMIT 1`)
        .all('path', 'path') as Array<{ detail: string }>;
      expect(use.some((p) => p.detail.includes('SCAN '))).toBe(false);
      const queued = db
        .prepare(`EXPLAIN QUERY PLAN SELECT 1 FROM ${prefix}_file_cleanup WHERE relative_path=? LIMIT 1`)
        .all('path') as Array<{ detail: string }>;
      expect(queued.some((p) => p.detail.includes('SCAN '))).toBe(false);
    }
  } finally {
    db.close();
  }
});
