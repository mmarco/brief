import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, open, ProfileTooNewError, readProfileVersion } from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
import { getSourceRecord } from './source/sourceRecords';
import { whatsappRepository } from './whatsapp/whatsapp';

/** Migration 132 (messaging-polish D2): WhatsApp's album and HD links on each message, NULL until a later import. */
let root: string;
let path: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'brief-whatsapp-links-'));
  path = join(root, 'isolated.sqlite');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('an imported message gains empty link columns and keeps its revision and payload', () => {
  const old = openAt(path, 131);
  const record = seedRecord(old, 'whatsapp', 'photo');
  const before = whatsappRepository.readStored(old, record)!.payload;
  old.close();
  const applied: number[] = [];
  const db = open(path, { onMigrated: (versions) => applied.push(...versions) });
  try {
    expect(applied).toEqual([132]);
    expect(db.prepare('SELECT album_key,hd_of_key FROM whatsapp_messages').all()).toEqual([
      { album_key: null, hd_of_key: null },
    ]);
    expect(getSourceRecord(db, record.id)?.revision).toBe(record.revision);
    expect(whatsappRepository.readStored(db, record)?.payload).toEqual(before);
  } finally {
    db.close();
  }
});

it('the columns accept only a bare message id', () => {
  openAt(path, 131).close();
  const db = open(path);
  try {
    seedRecord(db, 'whatsapp', 'photo');
    const set = (column: 'album_key' | 'hd_of_key', value: string) =>
      db.prepare(`UPDATE whatsapp_messages SET ${column}=?`).run(value);
    for (const column of ['album_key', 'hd_of_key'] as const) {
      expect(() => set(column, '3A00000000000000AAAA')).not.toThrow();
      expect(() => set(column, 'A'.repeat(128))).not.toThrow();
      for (const bad of ['abc', 'bad key', 'id:3A00', 'A'.repeat(129), ''])
        expect(() => set(column, bad)).toThrow(/CHECK constraint/);
    }
  } finally {
    db.close();
  }
});

it('the migration stamps its own version', () => {
  const migration = MIGRATIONS.find((m) => m.version === 132);
  expect(migration?.name).toBe('132_whatsapp_message_links');
  expect(migration?.foreignKeysOff).toBeUndefined();
  expect(migration?.sql).toMatch(/INSERT INTO schema_migrations\(version,applied_at\) VALUES\(132,/);
  openAt(path, 131).close();
  const db = open(path);
  try {
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=132').pluck().get()).toBe(132);
    expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
    db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,1)').run(LATEST_SCHEMA_VERSION + 1);
  } finally {
    db.close();
  }
  // A newer profile is refused as usual.
  expect(() => open(path)).toThrow(ProfileTooNewError);
});
