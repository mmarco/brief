import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-drive-051-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('migration 051: Drive metadata', () => {
  it('adds only an unconnected Drive kind and source-owned table', () => {
    const db = open(path);
    try {
      expect(MIGRATIONS.find((m) => m.version === 51)).toMatchObject({ version: 51, name: '051_google_drive_files' });
      expect(MIGRATIONS.find((m) => m.version === 51)).not.toHaveProperty('foreignKeysOff');
      expect(MIGRATIONS.find((m) => m.version === 51)).not.toHaveProperty('precheck');
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=51').get()).toEqual({ n: 1 });
      expect(db.prepare("SELECT source FROM source_kinds WHERE source='google-drive'").get()).toEqual({
        source: 'google-drive',
      });
      expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='google-drive'").get()).toEqual({ n: 0 });
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    } finally {
      db.close();
    }
  });
  it('preserves a populated 050 profile', () => {
    const old = openAt(path, 50);
    const before = seedRecord(old, 'gmail', 'kept');
    old.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT kind,native_key FROM source_records WHERE id=?').get(before.id)).toEqual({
        kind: 'gmail',
        native_key: before.native_key,
      });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
