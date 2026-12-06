/**
 * Migration 055 (add-slack-source) on owned temporary profiles: a fresh
 * profile has the slack kind and tables; a 054 profile gains them and nothing
 * else moves, no Slack account exists or is enabled, and the profile is past
 * 054 (so older builds refuse it).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';
import { SOURCE_KINDS } from '../source/contract';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-055-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const TABLES = [
  'slack_chat_mention_progress',
  'slack_chat_mentions',
  'slack_accounts',
  'slack_attachment_downloads',
  'slack_attachments',
  'slack_conversations',
  'slack_emoji',
  'slack_file_cleanup',
  'slack_messages',
  'slack_profiles',
  'slack_send_attempts',
  'slack_send_authorizations',
  'slack_threads',
  'slack_vip_users',
];
const tables = (db: Db): string[] =>
  (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'slack\\_%' ESCAPE '\\' ORDER BY name")
      .all() as Array<{ name: string }>
  ).map((r) => r.name);

function snapshot(db: Db) {
  return {
    records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
    accounts: db.prepare('SELECT id,source,account_key FROM source_accounts ORDER BY id').all(),
    connections: db
      .prepare('SELECT account_id,enabled,generation,phase FROM source_connections ORDER BY account_id')
      .all(),
    work: db.prepare('SELECT id,target_id,record_id FROM source_projection_work ORDER BY id').all(),
  };
}

describe('migration 055: slack source', () => {
  it('stamps its own row once and adds the kind and tables', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(55);
    const db = open(path);
    try {
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=55')).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(tables(db)).toEqual([...TABLES].sort());
      const kinds = (
        db.prepare('SELECT source FROM source_kinds ORDER BY source').all() as Array<{ source: string }>
      ).map((r) => r.source);
      expect(kinds).toEqual([...SOURCE_KINDS].sort());
    } finally {
      db.close();
    }
  });

  it('upgrades a 054 profile without moving anything or enabling Slack', () => {
    const old = openAt(path, 54);
    let before: ReturnType<typeof snapshot>;
    try {
      seedAllSources(old);
      before = snapshot(old);
    } finally {
      old.close();
    }
    const db = open(path);
    try {
      expect(snapshot(db)).toEqual(before);
      expect(count(db, "SELECT count(*) n FROM source_accounts WHERE source='slack'")).toBe(0);
      expect(tables(db)).toEqual([...TABLES].sort());
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('leaves a profile an older build refuses (its version is past 054)', () => {
    open(path).close();
    // ProfileTooNewError itself is pinned by migrationGuards.test.ts and e2e/profile-too-new.spec.ts.
    const db = open(path);
    try {
      expect(count(db, 'SELECT max(version) n FROM schema_migrations')).toBeGreaterThan(54);
    } finally {
      db.close();
    }
  });
});
