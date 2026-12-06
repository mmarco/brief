/**
 * Migration 082 (complete-uat-ws03-chat-threads-stars D3) on owned temporary
 * profiles: one partial index of the user's own Slack originals, the authored
 * arm of Threads membership, added to an 081 profile without moving a row and
 * stamped once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-roots-082-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const index = (db: Db) =>
  db.prepare("SELECT tbl_name,sql FROM sqlite_master WHERE type='index' AND name='slack_chat_outgoing_roots'").get() as
    { tbl_name: string; sql: string } | undefined;
const snapshot = (db: Db) => ({
  records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
  slack: db.prepare('SELECT record_id,ts,thread_ts,direction FROM slack_messages ORDER BY record_id').all(),
});

describe('migration 082: Slack outgoing roots index', () => {
  it('is an index only: no precheck and foreign keys on', () => {
    const migration = MIGRATIONS.find((m) => m.version === 82);
    expect(migration).toMatchObject({ version: 82, name: '082_slack_outgoing_roots' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(migration!.sql.replace(/--.*$/gm, '')).not.toMatch(/\b(DROP|DELETE|UPDATE|ALTER|CREATE TABLE)\b/i);
  });

  it('upgrades an 081 profile without moving a row, adding the partial index once', () => {
    const old = openAt(path, 81);
    let before: ReturnType<typeof snapshot>;
    try {
      seedAllSources(old);
      before = snapshot(old);
      expect(index(old)).toBeUndefined();
    } finally {
      old.close();
    }
    const reopened = openAt(path, 81);
    try {
      expect(applyMigrations(reopened, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.version).filter((v) => v > 81));
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      expect(snapshot(db)).toEqual(before);
      const created = index(db)!;
      expect(created.tbl_name).toBe('slack_messages');
      expect(created.sql.replace(/\s+/g, ' ')).toBe(
        "CREATE INDEX slack_chat_outgoing_roots ON slack_messages(account_id,conversation_id,ts) WHERE direction='outgoing' AND system=0 AND (thread_ts IS NULL OR thread_ts=ts)",
      );
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=82').pluck().get()).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });
});
