/**
 * Migration 060 (add-slack-source review) on owned temporary profiles:
 * slack_messages_thread rebuilt with ts, and five nullable check marks
 * (slack_conversations.profiles_due_at, walked_oldest, walked_newest and
 * import_since, slack_accounts.threads_failed_at)
 * added, on a 059 profile, without moving a row, stamped once, and applied by
 * set membership like every migration.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { catalogEntry, party, slackHarness, slackMessage, slackTs } from './testing/slack';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-060-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const columns = (db: Db, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const threadIndex = (db: Db): { columns: string[]; sql: string } => ({
  columns: (db.prepare("PRAGMA index_info('slack_messages_thread')").all() as Array<{ name: string }>).map(
    (c) => c.name,
  ),
  sql: db
    .prepare("SELECT sql FROM sqlite_master WHERE type='index' AND name='slack_messages_thread'")
    .pluck()
    .get() as string,
});

describe('migration 060: a Slack thread index with ts', () => {
  // Value: protects=a thread's replies from a point on (Inbox's unread thread arm, the reader's replies) can seek one index, and the check's five new marks (profiles due, the walk's own oldest and newest points, the import a yield left owed, the view's last failure) arrive empty on an upgraded profile; fails_when=060 is not registered, is not self-stamping, leaves the 055 index without ts, rewrites a row, or adds a mark that is not nullable and empty; why_new=the migration is new (the marks were added by the pass-2, pass-3 and e1d080e1 reviews of add-slack-source); seam=none
  it('rebuilds the index and adds the empty marks on a 059 profile without moving a row, stamps once, and applies nothing again', () => {
    const migration = MIGRATIONS.find((m) => m.version === 60);
    expect(migration).toMatchObject({ version: 60, name: '060_slack_thread_index' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const sql = migration!.sql.replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/\b(DELETE|UPDATE|CREATE TABLE)\b/i);
    // Additive only: each ALTER adds one nullable column, no default.
    expect(sql.match(/ALTER TABLE [^;]+;/g)).toEqual([
      'ALTER TABLE slack_conversations ADD COLUMN profiles_due_at INTEGER;',
      'ALTER TABLE slack_conversations ADD COLUMN walked_oldest TEXT;',
      'ALTER TABLE slack_conversations ADD COLUMN walked_newest TEXT;',
      'ALTER TABLE slack_conversations ADD COLUMN import_since TEXT;',
      'ALTER TABLE slack_accounts ADD COLUMN threads_failed_at INTEGER;',
    ]);

    const old = openAt(path, 59);
    let before: unknown[];
    try {
      expect(threadIndex(old).columns).toEqual(['account_id', 'conversation_id', 'thread_ts']);
      expect(columns(old, 'slack_conversations')).not.toContain('profiles_due_at');
      for (const mark of ['walked_oldest', 'walked_newest', 'import_since'])
        expect(columns(old, 'slack_conversations')).not.toContain(mark);
      expect(columns(old, 'slack_accounts')).not.toContain('threads_failed_at');
      const t = slackHarness([catalogEntry('C1', 'channel')], old);
      const root = slackTs(1_790_000_000);
      t.send([
        slackMessage({ conversation: 'C1', ts: root, threadTs: root, replyCount: 1, from: party('U1ANA', 'Anna') }),
        slackMessage({ conversation: 'C1', ts: slackTs(1_790_000_060), threadTs: root, from: party('U1ANA', 'Anna') }),
      ]);
      before = old.prepare('SELECT record_id,ts,thread_ts FROM slack_messages ORDER BY record_id').all();
      expect(before).toHaveLength(2);
    } finally {
      old.close();
    }
    const reopened = openAt(path, 59);
    try {
      expect(applyMigrations(reopened, MIGRATIONS).filter((v) => v <= 60)).toEqual([60]);
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      expect(threadIndex(db).columns).toEqual(['account_id', 'conversation_id', 'thread_ts', 'ts']);
      expect(threadIndex(db).sql).toMatch(/WHERE thread_ts IS NOT NULL$/);
      expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=60').pluck().get()).toBe(1);
      expect(db.prepare('SELECT record_id,ts,thread_ts FROM slack_messages ORDER BY record_id').all()).toEqual(before);
      expect(db.prepare('SELECT count(*) FROM slack_conversations').pluck().get()).toBeGreaterThan(0);
      expect(
        db.prepare('SELECT count(*) FROM slack_conversations WHERE profiles_due_at IS NOT NULL').pluck().get(),
      ).toBe(0);
      expect(
        db
          .prepare(
            'SELECT count(*) FROM slack_conversations WHERE walked_oldest IS NOT NULL OR walked_newest IS NOT NULL OR import_since IS NOT NULL',
          )
          .pluck()
          .get(),
      ).toBe(0);
      expect(db.prepare('SELECT count(*) FROM slack_accounts').pluck().get()).toBe(1);
      expect(db.prepare('SELECT count(*) FROM slack_accounts WHERE threads_failed_at IS NOT NULL').pluck().get()).toBe(
        0,
      );
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });
});
