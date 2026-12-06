/**
 * Migration 092 (prioritized-attention-by-turn, D6) on owned temporary profiles: the local Done marks table. Additive:
 * foreign keys on, no precheck, stamped once. Each mark write moves its account's attention generation, as a
 * conversation override does.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, ProfileTooNewError, type Db } from './index';
import { openAt } from './testing/openAt';
import { activateAccount } from './source/sourceRepositoryHelpers';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-inbox-conversation-done-092-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const revision = (db: Db, accountId: string): number =>
  (
    db
      .prepare('SELECT coalesce(max(revision),0) r FROM inbox_attention_accounts WHERE account_id=?')
      .get(accountId) as {
      r: number;
    }
  ).r;

describe('migration 092: inbox conversation done', () => {
  it('upgrades 091 additively: no precheck, foreign keys on, stamped once, repeat startup applies nothing', () => {
    const migration = MIGRATIONS.find((m) => m.version === 92);
    expect(migration).toMatchObject({ version: 92, name: '092_inbox_conversation_done' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(92);
    openAt(path, 91).close();
    const db = open(path);
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=92').get()).toEqual({ n: 1 });
      expect(
        db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='inbox_conversation_done'`).get(),
      ).toEqual({ name: 'inbox_conversation_done' });
      expect(
        db
          .prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='inbox_conversation_done'`)
          .all()
          .map((r) => (r as { name: string }).name)
          .sort(),
      ).toEqual(['inbox_conversation_done_delete', 'inbox_conversation_done_insert', 'inbox_conversation_done_update']);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    } finally {
      db.close();
    }
    const again = open(path);
    try {
      expect(again.prepare('SELECT count(*) n FROM schema_migrations WHERE version=92').get()).toEqual({ n: 1 });
    } finally {
      again.close();
    }
  });

  it('constrains values as the conversation override key does', () => {
    const db = open(path);
    try {
      const insert = db.prepare(
        `INSERT INTO inbox_conversation_done(source,account_key,identity_kind,native_conversation_id,done_through,updated_at)
        VALUES(?,?,?,?,?,?)`,
      );
      expect(() => insert.run('rss', 'k', 'native', 'c', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', '', 'native', 'c', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', 'k', 'thread', 'c', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', 'k', 'native', '', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', 'k', 'native', 'c', null, 1)).toThrow(/NOT NULL/);
      insert.run('outlook-mail', 'k', 'record', 'outlook-mail:r1', 5, 1);
      expect(() => insert.run('outlook-mail', 'k', 'record', 'outlook-mail:r1', 6, 2)).toThrow(/UNIQUE|PRIMARY/);
    } finally {
      db.close();
    }
  });

  it('raises the attention revision of the matching account on insert, update and delete', () => {
    const db = open(path);
    try {
      const gmail = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable').account;
      const other = activateAccount(db, 'gmail', 'other@example.test', null, 'unavailable').account;
      const before = revision(db, gmail.id),
        otherBefore = revision(db, other.id);
      db.prepare(
        `INSERT INTO inbox_conversation_done(source,account_key,identity_kind,native_conversation_id,done_through,updated_at)
        VALUES('gmail',?,'native','t1',100,1)`,
      ).run(gmail.account_key);
      const afterInsert = revision(db, gmail.id);
      expect(afterInsert).toBeGreaterThan(before);
      db.prepare(
        `UPDATE inbox_conversation_done SET done_through=200,updated_at=2 WHERE native_conversation_id='t1'`,
      ).run();
      const afterUpdate = revision(db, gmail.id);
      expect(afterUpdate).toBeGreaterThan(afterInsert);
      db.prepare(`DELETE FROM inbox_conversation_done WHERE native_conversation_id='t1'`).run();
      expect(revision(db, gmail.id)).toBeGreaterThan(afterUpdate);
      // Another account of the same source is not moved.
      expect(revision(db, other.id)).toBe(otherBefore);
    } finally {
      db.close();
    }
  });

  it('refuses a newer profile', () => {
    const db = open(path);
    db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,1)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
    const raw = new Database(path, { readonly: true });
    try {
      expect(raw.prepare('SELECT max(version) v FROM schema_migrations').get()).toEqual({
        v: LATEST_SCHEMA_VERSION + 1,
      });
    } finally {
      raw.close();
    }
  });
});
