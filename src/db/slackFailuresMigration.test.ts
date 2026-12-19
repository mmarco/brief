/**
 * Migration 061 (slack-refused-conversations) on owned temporary profiles:
 * three nullable marks of a Slack refusal (failed_at, failure_code,
 * failure_count) on slack_conversations and slack_threads, added on a 060
 * profile without moving a row, stamped once, and applied by set membership
 * like every migration.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { catalogEntry, slackHarness } from './testing/slack';
import { setSlackThreadState } from './slack/slackConversations';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-061-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const columns = (db: Db, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const MARKS = ['failed_at', 'failure_code', 'failure_count'];

describe('migration 061: refusal marks for Slack conversations and threads', () => {
  // Value: protects=a conversation or thread Slack refused can be set aside and shown, and arrives with no refusal on an upgraded profile, so nothing is held back by the upgrade; fails_when=061 is not registered, is not self-stamping, rewrites or deletes a row, or adds a mark that is not nullable and empty; why_new=the migration is new (P1 "one refused conversation blocks every later check"); seam=none
  it('adds the empty marks on a 060 profile without moving a row, stamps once, and applies nothing again', () => {
    const migration = MIGRATIONS.find((m) => m.version === 61);
    expect(migration).toMatchObject({ version: 61, name: '061_slack_conversation_failures' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const sql = migration!.sql.replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\b(DELETE|UPDATE|CREATE|DROP)\b/i);
    expect(sql.match(/ALTER TABLE [^;]+;/g)).toEqual([
      'ALTER TABLE slack_conversations ADD COLUMN failed_at INTEGER;',
      'ALTER TABLE slack_conversations ADD COLUMN failure_code TEXT;',
      'ALTER TABLE slack_conversations ADD COLUMN failure_count INTEGER;',
      'ALTER TABLE slack_threads ADD COLUMN failed_at INTEGER;',
      'ALTER TABLE slack_threads ADD COLUMN failure_code TEXT;',
      'ALTER TABLE slack_threads ADD COLUMN failure_count INTEGER;',
    ]);

    const old = openAt(path, 60);
    let before: { conversations: unknown[]; threads: unknown[] };
    try {
      for (const table of ['slack_conversations', 'slack_threads'])
        for (const mark of MARKS) expect(columns(old, table)).not.toContain(mark);
      const t = slackHarness([catalogEntry('C1', 'channel'), catalogEntry('D1', 'im')], old);
      setSlackThreadState(old, t.account, 'C1', '1790000000.000100', true, null);
      before = {
        conversations: old.prepare('SELECT * FROM slack_conversations ORDER BY conversation_id').all(),
        threads: old.prepare('SELECT * FROM slack_threads ORDER BY thread_ts').all(),
      };
      expect(before.conversations).toHaveLength(2);
      expect(before.threads).toHaveLength(1);
    } finally {
      old.close();
    }
    const reopened = openAt(path, 60);
    try {
      expect(applyMigrations(reopened, MIGRATIONS)).toEqual([
        61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88,
        89, 90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112,
        113, 114, 115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
      ]);
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      const strip = (rows: unknown[]): unknown[] =>
        rows.map((r) =>
          Object.fromEntries(
            Object.entries(r as object).filter(
              ([k]) =>
                !MARKS.includes(k) &&
                !['preferences_acquired_at', 'member_ids_json', 'members_acquired_at'].includes(k),
            ),
          ),
        );
      expect(strip(db.prepare('SELECT * FROM slack_conversations ORDER BY conversation_id').all())).toEqual(
        before.conversations,
      );
      expect(strip(db.prepare('SELECT * FROM slack_threads ORDER BY thread_ts').all())).toEqual(before.threads);
      for (const table of ['slack_conversations', 'slack_threads']) {
        for (const mark of MARKS) expect(columns(db, table)).toContain(mark);
        expect(
          db
            .prepare(
              `SELECT count(*) FROM ${table} WHERE failed_at IS NOT NULL OR failure_code IS NOT NULL OR failure_count IS NOT NULL`,
            )
            .pluck()
            .get(),
        ).toBe(0);
      }
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=61').pluck().get()).toBe(1);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });
});
