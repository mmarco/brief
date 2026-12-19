/**
 * Migration 049 (add-obsidian-source) on owned temporary profiles: a fresh
 * profile has the obsidian kind and tables; a 048 profile gains them and
 * nothing else moves, foreign keys stay on, and no Obsidian account exists.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';
import { SOURCE_KINDS } from '../source/contract';
import { ensureSourceAccount } from './source/sourceAccounts';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-obsidian-049-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const TABLES = [
  'obsidian_vaults',
  'obsidian_account_state',
  'obsidian_files',
  'obsidian_notes',
  'obsidian_note_tags',
  'obsidian_note_links',
];
const tables = (db: Db): string[] =>
  (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'obsidian\\_%' ESCAPE '\\' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((r) => r.name);

/** Every row of every table the profile had at 048, so any change is visible. */
function snapshot(db: Db): Record<string, unknown[]> {
  const names = (
    db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='table' AND sql NOT LIKE 'CREATE VIRTUAL%'
    AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE 'obsidian\\_%' ESCAPE '\\' AND name NOT LIKE 'rag\\_fts%' ESCAPE '\\' ORDER BY name`,
      )
      .all() as Array<{ name: string }>
  ).map((r) => r.name);
  return Object.fromEntries(
    names
      .filter((n) => n !== 'schema_migrations' && n !== 'source_kinds')
      .map((n) => [
        n,
        db
          .prepare(`SELECT * FROM "${n}"`)
          .all()
          .map((row) => JSON.stringify(row))
          .sort(),
      ]),
  );
}

describe('migration 049: obsidian source', () => {
  it('applies after 048, stamps version 49 once and adds the kind and tables', () => {
    const db = openAt(path, 49);
    try {
      expect(MIGRATIONS.find((m) => m.version === 49)).toMatchObject({ version: 49, name: '049_obsidian_source' });
      expect(MIGRATIONS.find((m) => m.version === 49)).not.toHaveProperty('foreignKeysOff');
      expect(MIGRATIONS.find((m) => m.version === 49)).not.toHaveProperty('precheck');
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=49')).toBe(1);
      expect(
        applyMigrations(
          db,
          MIGRATIONS.filter((m) => m.version <= 49),
        ),
      ).toEqual([]);
      expect(tables(db)).toEqual([...TABLES].sort());
      const kinds = (
        db.prepare('SELECT source FROM source_kinds ORDER BY source').all() as Array<{ source: string }>
      ).map((r) => r.source);
      expect(kinds).toEqual(
        SOURCE_KINDS.filter(
          (source) =>
            source !== 'google-drive' && source !== 'slack' && source !== 'outlook-mail' && source !== 'teams',
        ).sort(),
      );
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally {
      db.close();
    }
  });

  it('upgrades a 048 profile without touching its rows or enabling Obsidian', () => {
    const old = openAt(path, 48);
    let before: Record<string, unknown[]>;
    try {
      expect(seedAllSources(old).map((r) => r.kind)).not.toContain('obsidian');
      before = snapshot(old);
    } finally {
      old.close();
    }
    // Up to 049 only: later migrations change other tables on purpose.
    const db = openAt(path, 49);
    try {
      expect(count(db, 'SELECT max(version) n FROM schema_migrations')).toBe(49);
      expect(snapshot(db)).toEqual(before);
      expect(count(db, "SELECT count(*) n FROM source_accounts WHERE source='obsidian'")).toBe(0);
      expect(tables(db)).toEqual([...TABLES].sort());
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('enforces the stored note shape', () => {
    const db = open(path);
    try {
      const account = ensureSourceAccount(db, 'obsidian', 'obsidian:/v');
      const file = (fields: string, values: string) =>
        db
          .prepare(
            `INSERT INTO obsidian_files(account_id,path,kind,name_key,inode,size,mtime_ns,ctime_ns${fields}) VALUES('${account.id}','x.png','file','x.png','1',1,'1','1'${values})`,
          )
          .run();
      // A file that is not a note carries no hash and no record.
      expect(() => file(',sha256', ",'abc'")).toThrow(/CHECK/);
      expect(() => file(',state', ",'lost'")).toThrow(/CHECK/);
      file('', '');
    } finally {
      db.close();
    }
  });
});
