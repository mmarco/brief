/**
 * add-personal-test-profiles task 5.4: the column coverage check reads the SOURCE schema before any copy. SQLite never
 * opens the source (a read-only open makes `-wal` and `-shm` files beside a closed database), so the routine reads the
 * schema table from the file bytes, the committed write-ahead log included. Every database here is generated in the
 * temporary folder.
 */
import Database from 'better-sqlite3';
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, open } from '../../src/db/index';
import { readSourceSchema, sourceSchemaCoverage } from '../../scripts/personal-profiles/sourceSchema';

let root = '';
let latest = '';
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-schema-')));
  latest = join(root, 'latest');
  mkdirSync(latest);
  open(join(latest, 'brief.db')).close();
});
afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

/** The names, sizes and modification times of a directory's files. */
function listing(dir: string): string[] {
  return readdirSync(dir)
    .sort()
    .map((name) => {
      const info = statSync(join(dir, name));
      return `${name}:${info.size}:${info.mtimeMs}`;
    });
}

function sqliteSchema(path: string): Array<{ type: string; name: string; tableName: string; sql: string | null }> {
  const db = new Database(path, { readonly: true });
  try {
    return db
      .prepare('SELECT type, name, tbl_name AS tableName, sql FROM sqlite_master ORDER BY type, name')
      .all() as Array<{ type: string; name: string; tableName: string; sql: string | null }>;
  } finally {
    db.close();
  }
}

const sorted = <T extends { type: string; name: string }>(entries: T[]): T[] =>
  [...entries].sort((a, b) => (a.type + a.name < b.type + b.name ? -1 : a.type + a.name > b.type + b.name ? 1 : 0));

describe('readSourceSchema', () => {
  it('reads the schema table and the version of a closed profile without a change to its directory', () => {
    const before = listing(latest);
    const schema = readSourceSchema(join(latest, 'brief.db'));
    expect(listing(latest)).toEqual(before);
    expect(schema.version).toBe(LATEST_SCHEMA_VERSION);
    // Compare with SQLite's own read of a second database that the same migrations made, so the source stays as it is.
    const twin = join(root, 'twin');
    mkdirSync(twin, { recursive: true });
    open(join(twin, 'brief.db')).close();
    expect(sorted(schema.entries)).toEqual(sqliteSchema(join(twin, 'brief.db')));
    expect(schema.entries.length).toBeGreaterThan(300);
  });

  it('reads schema changes that are only in the committed write-ahead log, with small pages and long statements', () => {
    const dir = join(root, 'wal');
    mkdirSync(dir);
    const path = join(dir, 'brief.db');
    const writer = new Database(path);
    writer.pragma('page_size = 1024');
    writer.pragma('journal_mode = WAL');
    writer.pragma('wal_autocheckpoint = 0');
    writer.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)');
    for (let i = 0; i < 60; i++) writer.exec(`CREATE TABLE t${i}(a TEXT, b INTEGER)`);
    writer.pragma('wal_checkpoint(TRUNCATE)');
    // After the checkpoint: a statement longer than a page (overflow pages) and a version, both in the log only.
    const values = Array.from({ length: 400 }, (_, i) => `'value${i}'`).join(',');
    writer.exec(`CREATE TABLE long_check(kind TEXT CHECK(kind IN (${values})))`);
    writer.exec('INSERT INTO schema_migrations VALUES(7, 1), (12, 2)');
    // An open transaction that is not committed stays out of the read.
    writer.exec('BEGIN; CREATE TABLE uncommitted(x)');
    const schema = readSourceSchema(path);
    writer.exec('ROLLBACK');
    expect(schema.entries.map((e) => e.name)).toContain('long_check');
    expect(schema.entries.find((e) => e.name === 'long_check')!.sql).toContain("'value399'");
    expect(schema.entries.map((e) => e.name)).not.toContain('uncommitted');
    expect(schema.entries.filter((e) => /^t\d+$/.test(e.name))).toHaveLength(60);
    expect(schema.version).toBe(12);
    writer.close();
  });

  it('reads an empty file as an empty schema', () => {
    const dir = join(root, 'empty');
    mkdirSync(dir);
    new Database(join(dir, 'brief.db')).close();
    expect(readSourceSchema(join(dir, 'brief.db'))).toMatchObject({ entries: [], version: null });
  });
});

describe('sourceSchemaCoverage', () => {
  it('passes on the latest schema', () => {
    expect(sourceSchemaCoverage(join(latest, 'brief.db'))).toMatchObject({
      version: LATEST_SCHEMA_VERSION,
      unknownTables: [],
      unclassifiedColumns: [],
      unreadableTables: [],
    });
  });

  it('names a table that the current migrations do not make and a column without a class', () => {
    const dir = join(root, 'legacy');
    mkdirSync(dir);
    const path = join(dir, 'brief.db');
    const db = open(path);
    db.exec(
      'CREATE TABLE legacy_notes(id TEXT PRIMARY KEY, body TEXT); ALTER TABLE gmail_messages ADD COLUMN leaked TEXT',
    );
    db.close();
    const coverage = sourceSchemaCoverage(path);
    expect(coverage.unknownTables).toEqual(['legacy_notes']);
    expect(coverage.unclassifiedColumns).toEqual(['gmail_messages.leaked', 'legacy_notes.body', 'legacy_notes.id']);
  });
});
