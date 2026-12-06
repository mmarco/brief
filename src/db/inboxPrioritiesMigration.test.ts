/**
 * Migration 098 (add-inbox-priorities, D5) on owned temporary profiles: priorities, their model answers, the day state,
 * the replies sent in Brief, and the replaced Done time. Additive: foreign keys on, no precheck, stamped once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, schemaVersionOf, type Db } from './index';
import { openAt } from './testing/openAt';
import { activateAccount } from './source/sourceRepositoryHelpers';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-inbox-priorities-098-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const policyRevision = (db: Db): number =>
  (db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').get() as { revision: number }).revision;
const accountRevision = (db: Db, accountId: string): number =>
  (
    db
      .prepare('SELECT coalesce(max(revision),0) r FROM inbox_attention_accounts WHERE account_id=?')
      .get(accountId) as { r: number }
  ).r;
const tableNames = (db: Db): string[] =>
  db
    .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
    .all()
    .map((r) => (r as { name: string }).name);
const triggerNames = (db: Db, table: string): string[] =>
  db
    .prepare(`SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name=?`)
    .all(table)
    .map((r) => (r as { name: string }).name)
    .sort();

const insertPriority = (db: Db, id: string, quadrant: number, rank: number): void => {
  db.prepare(
    `INSERT INTO inbox_priorities(id,quadrant,rank,text,text_updated_at,created_at,updated_at) VALUES(?,?,?,?,1,1,1)`,
  ).run(id, quadrant, rank, `priority ${id}`);
};

describe('migration 098: inbox priorities', () => {
  it('upgrades 097 additively: four tables, one state row, stamped once, repeat startup applies nothing', () => {
    const migration = MIGRATIONS.find((m) => m.version === 98);
    expect(migration).toMatchObject({ version: 98, name: '098_inbox_priorities' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');

    const old = openAt(path, 97);
    old
      .prepare(
        `INSERT INTO inbox_conversation_done(source,account_key,identity_kind,native_conversation_id,done_through,updated_at)
        VALUES('gmail','k','native','t1',100,1)`,
      )
      .run();
    old.close();

    const startedAt = Date.now();
    const db = open(path);
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(schemaVersionOf(db)).toBe(LATEST_SCHEMA_VERSION);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=98').get()).toEqual({ n: 1 });
      expect(tableNames(db)).toEqual(
        expect.arrayContaining([
          'inbox_priorities',
          'inbox_priority_answers',
          'inbox_priority_state',
          'inbox_conversation_answered',
        ]),
      );
      const state = db.prepare('SELECT matching_on, reset_at, prompt_day FROM inbox_priority_state').all() as {
        matching_on: number;
        reset_at: number;
        prompt_day: string | null;
      }[];
      expect(state).toHaveLength(1);
      expect(state[0]?.matching_on).toBe(0);
      expect(state[0]?.prompt_day).toBeNull();
      expect(state[0]?.reset_at).toBeGreaterThanOrEqual(Math.floor(startedAt / 1000) * 1000);
      expect(state[0]?.reset_at).toBeLessThanOrEqual(Date.now() + 1000);
      // An existing Done mark keeps its values and gains no replaced Done mark or time.
      expect(
        db
          .prepare(
            `SELECT done_through, updated_at, previous_done_through, previous_updated_at
            FROM inbox_conversation_done WHERE native_conversation_id='t1'`,
          )
          .get(),
      ).toEqual({ done_through: 100, updated_at: 1, previous_done_through: null, previous_updated_at: null });
      const doneColumns = db.prepare(`PRAGMA table_info(inbox_conversation_done)`).all() as {
        name: string;
        type: string;
        notnull: number;
      }[];
      expect(doneColumns.filter((c) => c.name.startsWith('previous_'))).toEqual([
        expect.objectContaining({ name: 'previous_done_through', type: 'INTEGER', notnull: 0 }),
        expect.objectContaining({ name: 'previous_updated_at', type: 'INTEGER', notnull: 0 }),
      ]);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    } finally {
      db.close();
    }
    const again = open(path);
    try {
      expect(again.prepare('SELECT count(*) n FROM schema_migrations WHERE version=98').get()).toEqual({ n: 1 });
      expect(again.prepare('SELECT count(*) n FROM inbox_priority_state').get()).toEqual({ n: 1 });
    } finally {
      again.close();
    }
  });

  it('constrains priorities: quadrant 1 to 4, one priority per quadrant and rank, one state row', () => {
    const db = open(path);
    try {
      insertPriority(db, 'p1', 1, 1);
      expect(() => insertPriority(db, 'p0', 0, 1)).toThrow(/CHECK/);
      expect(() => insertPriority(db, 'p5', 5, 1)).toThrow(/CHECK/);
      expect(() => insertPriority(db, 'p2', 1, 1)).toThrow(/UNIQUE/);
      insertPriority(db, 'p2', 2, 1);
      expect(() => db.prepare('INSERT INTO inbox_priority_state(id,matching_on,reset_at) VALUES(2,0,1)').run()).toThrow(
        /CHECK/,
      );
      expect(db.prepare('SELECT today_marked_at, group_position FROM inbox_priorities WHERE id=?').get('p1')).toEqual({
        today_marked_at: null,
        group_position: null,
      });
    } finally {
      db.close();
    }
  });

  it('moves the global attention revision on every priority and state write', () => {
    const db = open(path);
    try {
      expect(triggerNames(db, 'inbox_priority_answers')).toEqual([]);
      let before = policyRevision(db);
      insertPriority(db, 'p1', 1, 1);
      expect(policyRevision(db)).toBeGreaterThan(before);
      before = policyRevision(db);
      db.prepare(`UPDATE inbox_priorities SET text='new', today_marked_at=2 WHERE id='p1'`).run();
      expect(policyRevision(db)).toBeGreaterThan(before);
      before = policyRevision(db);
      db.prepare(`UPDATE inbox_priority_state SET matching_on=1 WHERE id=1`).run();
      expect(policyRevision(db)).toBeGreaterThan(before);
      before = policyRevision(db);
      db.prepare(`DELETE FROM inbox_priorities WHERE id='p1'`).run();
      expect(policyRevision(db)).toBeGreaterThan(before);
    } finally {
      db.close();
    }
  });

  it('cascades answers with their record and their priority; the answers table has no row trigger', () => {
    const db = open(path);
    try {
      const account = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable').account;
      const insertRecord = db.prepare(
        `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
        VALUES(?,?,?,'message',1,'h',1,'h','live')`,
      );
      insertRecord.run('r1', account.id, 'n1');
      insertRecord.run('r2', account.id, 'n2');
      insertPriority(db, 'p1', 1, 1);
      insertPriority(db, 'p2', 2, 1);
      const answer = db.prepare(
        'INSERT INTO inbox_priority_answers(record_id,priority_id,probability,answered_at) VALUES(?,?,?,1)',
      );
      answer.run('r1', 'p1', 0.9);
      answer.run('r1', 'p2', 0.1);
      answer.run('r2', 'p1', 0.6);
      expect(() => answer.run('r1', 'p1', 0.2)).toThrow(/UNIQUE|PRIMARY/);
      expect(() => answer.run('missing', 'p1', 0.2)).toThrow(/FOREIGN KEY/);
      expect(() => answer.run('r2', 'missing', 0.2)).toThrow(/FOREIGN KEY/);

      db.prepare(`DELETE FROM inbox_priorities WHERE id='p1'`).run();
      expect(db.prepare('SELECT record_id, priority_id FROM inbox_priority_answers').all()).toEqual([
        { record_id: 'r1', priority_id: 'p2' },
      ]);
      db.prepare(`DELETE FROM source_records WHERE id='r1'`).run();
      expect(db.prepare('SELECT count(*) n FROM inbox_priority_answers').get()).toEqual({ n: 0 });
      expect(
        db
          .prepare(
            `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='inbox_priority_answers' AND sql IS NOT NULL`,
          )
          .all(),
      ).toEqual([{ name: 'inbox_priority_answers_priority' }]);
    } finally {
      db.close();
    }
  });

  it('keys replies sent in Brief as Done marks are keyed, and each write moves only its account', () => {
    const db = open(path);
    try {
      const gmail = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable').account;
      const other = activateAccount(db, 'gmail', 'other@example.test', null, 'unavailable').account;
      expect(triggerNames(db, 'inbox_conversation_answered')).toEqual([
        'inbox_conversation_answered_delete',
        'inbox_conversation_answered_insert',
        'inbox_conversation_answered_update',
      ]);
      const insert = db.prepare(
        `INSERT INTO inbox_conversation_answered(source,account_key,identity_kind,native_conversation_id,answered_through,updated_at)
        VALUES(?,?,?,?,?,?)`,
      );
      expect(() => insert.run('rss', 'k', 'native', 'c', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', '', 'native', 'c', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', 'k', 'thread', 'c', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', 'k', 'native', '', 1, 1)).toThrow(/CHECK/);
      expect(() => insert.run('gmail', 'k', 'native', 'c', null, 1)).toThrow(/NOT NULL/);

      const before = accountRevision(db, gmail.id),
        otherBefore = accountRevision(db, other.id);
      insert.run('gmail', gmail.account_key, 'native', 't1', 100, 1);
      expect(() => insert.run('gmail', gmail.account_key, 'native', 't1', 200, 2)).toThrow(/UNIQUE|PRIMARY/);
      const afterInsert = accountRevision(db, gmail.id);
      expect(afterInsert).toBeGreaterThan(before);
      db.prepare(
        `UPDATE inbox_conversation_answered SET answered_through=200,updated_at=2 WHERE native_conversation_id='t1'`,
      ).run();
      const afterUpdate = accountRevision(db, gmail.id);
      expect(afterUpdate).toBeGreaterThan(afterInsert);
      db.prepare(`DELETE FROM inbox_conversation_answered WHERE native_conversation_id='t1'`).run();
      expect(accountRevision(db, gmail.id)).toBeGreaterThan(afterUpdate);
      expect(accountRevision(db, other.id)).toBe(otherBefore);
    } finally {
      db.close();
    }
  });
});
