/** Migration 044 (move-list-reads-off-main) and the reader's read-only connection, on owned temporary profiles. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { LATEST_SCHEMA_VERSION, open, openReadOnly, ProfileVersionMismatchError } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const profile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-044-'));
  dirs.push(dir);
  return join(dir, 'brief.db');
};
const indexes = (db: Database.Database): string[] =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN ('gmail_messages_incomplete','contacts_name_order') ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((r) => r.name);

describe('migration 044: list read indexes', () => {
  it('upgrades a 043 profile with both indexes, keeping every row', () => {
    const path = profile();
    const old = openAt(path, 43);
    seedRecord(old, 'gmail', 'one');
    const before = old.prepare('SELECT count(*) n FROM gmail_messages').get();
    expect(indexes(old)).toEqual([]);
    old.close();
    const applied: number[] = [];
    const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
    try {
      expect(applied[0]).toBe(44);
      expect(indexes(db)).toEqual(['contacts_name_order', 'gmail_messages_incomplete']);
      expect(db.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual(before);
      expect(db.prepare('SELECT 1 FROM schema_migrations WHERE version=44').get()).toBeTruthy();
    } finally {
      db.close();
    }
  });
});

describe('openReadOnly', () => {
  it('reads a migrated profile and refuses every write', () => {
    const path = profile();
    const db = open(path);
    seedRecord(db, 'gmail', 'one');
    db.close();
    const reader = openReadOnly(path);
    try {
      expect(reader.prepare('SELECT count(*) n FROM gmail_messages').get()).toEqual({ n: 1 });
      expect(() => reader.prepare('DELETE FROM gmail_messages').run()).toThrow(/readonly/);
      expect(() => reader.exec('CREATE TABLE t(x)')).toThrow(/readonly/);
    } finally {
      reader.close();
    }
  });

  it('refuses an older and a newer profile, and a missing file', () => {
    const older = profile();
    openAt(older, 43).close();
    expect(() => openReadOnly(older)).toThrow(ProfileVersionMismatchError);
    const newer = profile();
    const db = open(newer);
    db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, 0)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => openReadOnly(newer)).toThrow(ProfileVersionMismatchError);
    expect(() => openReadOnly(join(dirs[0]!, 'absent.db'))).toThrow();
  });
});
