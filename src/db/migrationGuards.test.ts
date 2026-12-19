/**
 * The runner's three guards (refactor-reliability-foundation, profile-compatibility):
 * a migration must stamp its own version, versions and names are unique, and a
 * profile written by a newer build is refused before anything is written.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';

import {
  applyMigrations,
  DuplicateMigrationError,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  MigrationNotRecordedError,
  open,
  ProfileTooNewError,
  readProfileVersion,
  type Migration,
} from './index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-migration-guards-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const stamped = (version: number, sql: string): Migration => ({
  version,
  name: `${String(version).padStart(3, '0')}_test`,
  sql: `${sql}\nINSERT INTO schema_migrations(version,applied_at) VALUES(${version},0);`,
});

describe('stamp check', () => {
  test('a migration that does not record its version fails and leaves nothing behind', () => {
    const db = new Database(join(dir, 'a.db'));
    applyMigrations(db, [stamped(1, 'CREATE TABLE kept(x);')]);
    const forgetful: Migration = { version: 2, name: '002_forgetful', sql: 'CREATE TABLE partial(x);' };
    expect(() => applyMigrations(db, [stamped(1, 'CREATE TABLE kept(x);'), forgetful])).toThrow(
      MigrationNotRecordedError,
    );
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name='partial'`).get()).toBeUndefined();
    expect(
      (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
    ).toEqual([1]);
    // Fixed, it applies once and not again.
    expect(applyMigrations(db, [stamped(1, 'CREATE TABLE kept(x);'), stamped(2, 'CREATE TABLE partial(x);')])).toEqual([
      2,
    ]);
    expect(applyMigrations(db, [stamped(1, 'CREATE TABLE kept(x);'), stamped(2, 'CREATE TABLE partial(x);')])).toEqual(
      [],
    );
    db.close();
  });

  test('every shipped migration stamps itself', () => {
    const db = open(join(dir, 'b.db'));
    const versions = (
      db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as { version: number }[]
    ).map((r) => r.version);
    expect(versions).toEqual(MIGRATIONS.map((m) => m.version));
    db.close();
  });
});

describe('duplicate check', () => {
  test('a repeated version is refused before any migration runs', () => {
    const db = new Database(join(dir, 'c.db'));
    const dupe = [stamped(1, 'CREATE TABLE a(x);'), { ...stamped(1, 'CREATE TABLE b(x);'), name: '001_other' }];
    expect(() => applyMigrations(db, dupe)).toThrow(DuplicateMigrationError);
    expect(db.prepare(`SELECT name FROM sqlite_master WHERE name IN ('a','b')`).all()).toEqual([]);
    db.close();
  });

  test('a repeated name is refused', () => {
    const db = new Database(join(dir, 'd.db'));
    expect(() => applyMigrations(db, [stamped(1, ''), { ...stamped(2, ''), name: '001_test' }])).toThrow(
      DuplicateMigrationError,
    );
    db.close();
  });

  // Value: protects=the shipped migration list is pinned; fails_when=112–132 are not registered or a version is skipped; why_new=file content indexing (129), chat read observations (130), chat send dismissals (131) and WhatsApp message links (132); seam=none
  test('the shipped list is exactly versions 1–132, one entry each (pinned, not derived)', () => {
    expect(MIGRATIONS.map((m) => m.version)).toEqual(Array.from({ length: 132 }, (_, i) => i + 1));
  });

  test('102 preserves an older verified attachment while adding request intent', () => {
    const path = join(dir, 'message-attachment-upgrade.db');
    const old = openAt(path, 101);
    const record = seedRecord(old, 'gmail', 'verified-before-upgrade', {
      edit: (p) => {
        if (p.source === 'gmail')
          p.attachments = [
            {
              partKey: 'file',
              attachmentId: 'provider-file',
              filename: 'report.pdf',
              mimeType: 'application/pdf',
              disposition: 'attachment',
              contentId: null,
              size: 25_000_000,
              bodyFormat: null,
              charset: null,
              inlineData: null,
            },
          ];
      },
    });
    old
      .prepare(
        "UPDATE gmail_attachment_downloads SET state='downloaded',phase='ready',relative_path='saved',byte_count=25000000,digest='verified' WHERE attachment_id IN (SELECT id FROM gmail_attachments WHERE record_id=?)",
      )
      .run(record.id);
    old.close();
    const upgraded = open(path);
    expect(
      upgraded
        .prepare('SELECT state,relative_path,byte_count,digest,requested_at FROM gmail_attachment_downloads')
        .get(),
    ).toEqual({
      state: 'downloaded',
      relative_path: 'saved',
      byte_count: 25_000_000,
      digest: 'verified',
      requested_at: null,
    });
    upgraded.close();
  });

  test('the shipped list is unique and in order', () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(new Set(versions).size).toBe(versions.length);
    expect(new Set(MIGRATIONS.map((m) => m.name)).size).toBe(MIGRATIONS.length);
    expect([...versions].sort((a, b) => a - b)).toEqual(versions);
    expect(LATEST_SCHEMA_VERSION).toBe(versions[versions.length - 1]);
  });
});

describe('newer profile', () => {
  // What a refusal must not change: the database bytes and every WAL frame.
  // The -shm file is SQLite's shared-memory index, rewritten by any reader and
  // holding no data; an empty -wal created by the read-only probe holds none either.
  const durable = (): Record<string, string> =>
    Object.fromEntries(
      readdirSync(dir)
        .filter((f) => !f.endsWith('-shm'))
        .map((f) => [f, readFileSync(join(dir, f))] as const)
        .filter(([f, bytes]) => !(f.endsWith('-wal') && bytes.length === 0))
        .map(([f, bytes]): [string, string] => [f, bytes.toString('base64')])
        .sort((x, y) => x[0].localeCompare(y[0])),
    );

  function newerProfile(
    mode: 'wal' | 'delete',
    keepWalOpen: boolean,
  ): { path: string; holder: Database.Database | null } {
    const path = join(dir, 'brief.db');
    const db = new Database(path);
    db.pragma(`journal_mode = ${mode}`);
    db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
      INSERT INTO schema_migrations VALUES(${LATEST_SCHEMA_VERSION + 1}, 1);
      CREATE TABLE newer_data(x); INSERT INTO newer_data VALUES('keep me');`);
    if (keepWalOpen) return { path, holder: db };
    db.close();
    return { path, holder: null };
  }

  test.each([
    ['rollback journal', 'delete', false],
    ['cleanly closed WAL', 'wal', false],
    ['WAL with -wal and -shm present', 'wal', true],
  ] as const)('%s: refused, database and WAL frames byte-identical', (_label, mode, live) => {
    const { path, holder } = newerProfile(mode, live);
    const before = durable();
    expect(() => open(path)).toThrow(ProfileTooNewError);
    expect(durable()).toEqual(before);
    if (!live) expect(readdirSync(dir).filter((f) => f.endsWith('-journal'))).toEqual([]);
    holder?.close();
  });

  test('the error names both versions', () => {
    const { path } = newerProfile('wal', false);
    try {
      open(path);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ProfileTooNewError);
      expect((e as Error).message).toContain(`schema ${LATEST_SCHEMA_VERSION + 1}`);
      expect((e as Error).message).toContain(`up to ${LATEST_SCHEMA_VERSION}`);
    }
  });

  test('same-version and older profiles open normally; a missing file is a new profile', () => {
    expect(readProfileVersion(join(dir, 'missing.db'))).toBeNull();
    const path = join(dir, 'brief.db');
    open(path).close();
    expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
    const db = open(path);
    expect(db.prepare('SELECT count(*) n FROM schema_migrations').get()).toEqual({ n: MIGRATIONS.length });
    db.close();
  });
});
