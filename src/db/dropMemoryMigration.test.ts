/**
 * Migration 039 (park-hindsight-memory P2) on owned temporary profiles: the
 * derived memory state 038 created leaves the profile, and nothing else moves.
 * A profile at 037 applies 038 then 039 in one open; a profile that reached 038
 * and holds memory rows loses exactly those rows.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';
import { createChatWithFirstTurn } from './ask/chats';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-drop-memory-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const memoryTables = (db: Db): string[] =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'memory\\_%' ESCAPE '\\' ORDER BY name")
      .all() as { name: string }[]
  ).map((r) => r.name);

/** Everything 039 must leave exactly as it was. */
function snapshot(db: Db) {
  return {
    records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
    accounts: db.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all(),
    connections: db
      .prepare('SELECT account_id,enabled,generation,phase FROM source_connections ORDER BY account_id')
      .all(),
    contacts: count(db, 'SELECT count(*) n FROM contacts'),
    chats: db.prepare('SELECT id,title,head_message_id FROM chats ORDER BY id').all(),
    messages: count(db, 'SELECT count(*) n FROM chat_messages'),
    copies: count(db, 'SELECT count(*) n FROM chat_context_items'),
    targets: db.prepare("SELECT id,recipe FROM source_projection_targets WHERE id<>'memory' ORDER BY id").all(),
    work: db
      .prepare("SELECT id,target_id,record_id FROM source_projection_work WHERE target_id<>'memory' ORDER BY id")
      .all(),
  };
}

function expectNoMemory(db: Db): void {
  expect(memoryTables(db)).toEqual([]);
  expect(count(db, "SELECT count(*) n FROM source_projection_targets WHERE id='memory'")).toBe(0);
  expect(count(db, "SELECT count(*) n FROM source_projection_work WHERE target_id='memory'")).toBe(0);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}

describe('migration 039: drop memory', () => {
  it('is the last version, right after 038, and stamps its own row once', () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(versions.indexOf(39)).toBe(versions.indexOf(38) + 1);
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(39);
    const db = open(path);
    try {
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=39')).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expectNoMemory(db);
    } finally {
      db.close();
    }
  });

  it('takes a 037 profile through 038 and 039 in one open without moving anything else', () => {
    const old = openAt(path, 37);
    let before: ReturnType<typeof snapshot>;
    try {
      seedAllSources(old);
      createChatWithFirstTurn(old, { question: 'What did we decide?' }, 1_790_000_000_000);
      before = snapshot(old);
    } finally {
      old.close();
    }
    const db = open(path);
    try {
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version IN (38,39)')).toBe(2);
      expect(snapshot(db)).toEqual(before);
      expectNoMemory(db);
    } finally {
      db.close();
    }
  });

  it("drops a 038 profile's memory rows and memory projection work, and only those", () => {
    const old = openAt(path, 38);
    let before: ReturnType<typeof snapshot>;
    try {
      const records = seedAllSources(old);
      createChatWithFirstTurn(old, { question: 'Who was at dinner?' }, 1_790_000_000_000);
      const account = records[0]!.account_id;
      old
        .prepare('INSERT INTO memory_scope_progress(account_id,scope_generation,connection_generation) VALUES (?,1,1)')
        .run(account);
      old
        .prepare(
          `INSERT INTO memory_usage(id,policy_generation,window_started_at,state,reserved_requests,reserved_input_tokens,reserved_output_tokens,created_at)
        VALUES ('u1',1,0,'reported',1,4450,300,0)`,
        )
        .run();
      // Memory work queued next to the other targets' work for the same records.
      const work = old.prepare("SELECT * FROM source_projection_work WHERE target_id<>'memory' LIMIT 1").get() as
        Record<string, unknown> | undefined;
      if (work) {
        const cols = Object.keys(work);
        old
          .prepare(
            `INSERT OR IGNORE INTO source_projection_work(${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`,
          )
          .run({ ...work, id: `${String(work.id)}-memory`, target_id: 'memory' });
      }
      expect(count(old, "SELECT count(*) n FROM source_projection_work WHERE target_id='memory'")).toBeGreaterThan(0);
      expect(memoryTables(old).length).toBe(7);
      before = snapshot(old);
    } finally {
      old.close();
    }
    const db = open(path);
    try {
      expect(snapshot(db)).toEqual(before);
      expectNoMemory(db);
    } finally {
      db.close();
    }
  });
});
