/**
 * Migration 083 (complete-uat-ws03-chat-threads-stars D4) on owned temporary
 * profiles: one new table of exact-message stars and its account index, added
 * to an 082 profile without moving a row and stamped once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources, seedRecord } from './rag/testing';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-message-stars-083-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const table = (db: Db) =>
  db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='message_stars'").pluck().get() as
    string | undefined;
const snapshot = (db: Db) => ({
  records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
  mailStars: db.prepare('SELECT * FROM inbox_mail_stars ORDER BY account_id,identity_id').all(),
});

describe('migration 083: exact-message stars', () => {
  it('adds a table only: no precheck and foreign keys on', () => {
    const migration = MIGRATIONS.find((m) => m.version === 83);
    expect(migration).toMatchObject({ version: 83, name: '083_message_stars' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    // Triggers name UPDATE and DELETE events; no statement deletes, updates, drops or alters a row or table.
    expect(migration!.sql.replace(/--.*$/gm, '')).not.toMatch(/\b(DROP|ALTER)\b|DELETE\s+FROM|^\s*UPDATE\s/im);
  });

  it('upgrades an 082 profile without moving a row, creating the D4 table, its index and one stamp', () => {
    const old = openAt(path, 82);
    let before: ReturnType<typeof snapshot>;
    try {
      seedAllSources(old);
      before = snapshot(old);
      expect(table(old)).toBeUndefined();
    } finally {
      old.close();
    }
    const reopened = openAt(path, 82);
    try {
      expect(applyMigrations(reopened, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.version).filter((v) => v > 82));
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      expect(snapshot(db)).toEqual(before);
      expect(table(db)).toBeDefined();
      const columns = (
        db.prepare('PRAGMA table_info(message_stars)').all() as Array<{ name: string; notnull: number; pk: number }>
      ).map((c) => [c.name, c.notnull, c.pk]);
      expect(columns).toEqual([
        ['record_id', 1, 1],
        ['account_id', 1, 0],
        ['source', 1, 0],
        ['starred', 1, 0],
        ['revision', 1, 0],
        ['sync', 1, 0],
        ['sent_revision', 0, 0],
        ['failure', 0, 0],
        ['confirmed_at', 0, 0],
        ['updated_at', 1, 0],
      ]);
      expect(table(db)).toMatch(/WITHOUT ROWID/);
      expect(
        (db.prepare('PRAGMA index_info(message_stars_account)').all() as Array<{ name: string }>).map((c) => c.name),
      ).toEqual(['account_id', 'sync']);
      expect(db.prepare('PRAGMA foreign_key_list(message_stars)').all()).toEqual([
        expect.objectContaining({ table: 'source_accounts', from: 'account_id', to: 'id', on_delete: 'CASCADE' }),
      ]);
      expect(db.prepare('SELECT count(*) FROM message_stars').pluck().get()).toBe(0);
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=83').pluck().get()).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('refuses a row outside the fixed sync states or with a non-positive revision', () => {
    const db = open(path);
    try {
      const row = seedRecord(db, 'gmail', 'star-check');
      const insert = db.prepare(
        `INSERT INTO message_stars(record_id,account_id,source,starred,revision,sync,updated_at) VALUES(?,?,?,1,?,?,1)`,
      );
      expect(() => insert.run(row.id, row.account_id, 'gmail', 1, 'pending')).toThrow(/CHECK/);
      expect(() => insert.run(row.id, row.account_id, 'gmail', 0, 'local')).toThrow(/CHECK/);
      insert.run(row.id, row.account_id, 'gmail', 1, 'local');
      // A star bumps its account's Inbox revision, so Starred cursors follow it (070's star generations).
      expect(
        db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').pluck().get(row.account_id),
      ).toBeGreaterThan(0);
    } finally {
      db.close();
    }
  });

  // Value: protects=Starred cursors and Inbox list memos are invalidated only by what their reads show (the choice and
  // its sync state), not by dispatch bookkeeping; fails_when=every message_stars update moves the Inbox revision;
  // why_new=WS-03 review finding 7; seam=the trigger over a real profile
  it('moves the Inbox revision when the star or its sync changes, not for dispatch bookkeeping', () => {
    const db = open(path);
    try {
      const row = seedRecord(db, 'gmail', 'star-generation');
      db.prepare(
        `INSERT INTO message_stars(record_id,account_id,source,starred,revision,sync,updated_at) VALUES(?,?,'gmail',1,1,'saving',1)`,
      ).run(row.id, row.account_id);
      const revision = () =>
        db.prepare('SELECT revision FROM inbox_attention_accounts WHERE account_id=?').pluck().get(row.account_id);
      const update = (set: string) => db.prepare(`UPDATE message_stars SET ${set} WHERE record_id=?`).run(row.id);
      const start = revision();
      update('sent_revision=1,updated_at=2');
      update('revision=2,updated_at=3');
      update("failure='network'");
      expect(revision()).toBe(start);
      update("sync='synced',confirmed_at=4");
      expect(revision()).toBe((start as number) + 1);
      update('starred=0');
      expect(revision()).toBe((start as number) + 2);
    } finally {
      db.close();
    }
  });
});
