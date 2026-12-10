/**
 * Migration 057 (add-slack-source, slack-thread-catchup) on owned temporary
 * profiles: nullable marks for the followed-threads view and the thread-reply
 * sweep, added to a 056 profile without moving a row, stamped once, and
 * applied by set membership like every migration.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, LATEST_SCHEMA_VERSION, MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { seedAllSources } from './rag/testing';
import { activateSlack } from './slack/slackAccounts';
import { activateSlackAt, upsertHistoricalSlackCatalog as upsertSlackCatalog } from './testing/slack';
import { catalogEntry } from './testing/slack';

let dir: string;
let path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-057-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const count = (db: Db, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
const columns = (db: Db, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const ADDED = {
  slack_accounts: ['threads_checked_at', 'threads_until'],
  slack_threads: ['latest_reply', 'fetched_through'],
  slack_conversations: ['swept_at', 'sweep_status', 'swept_through'],
};
function snapshot(db: Db) {
  return {
    records: db.prepare('SELECT id,revision,state FROM source_records ORDER BY id').all(),
    accounts: db.prepare('SELECT * FROM slack_accounts ORDER BY account_id').all(),
    conversations: db
      .prepare(
        'SELECT account_id,conversation_id,selected,imported_mark,walked_latest FROM slack_conversations ORDER BY account_id,conversation_id',
      )
      .all(),
    threads: db
      .prepare(
        'SELECT account_id,conversation_id,thread_ts,subscribed,last_read FROM slack_threads ORDER BY account_id,conversation_id,thread_ts',
      )
      .all(),
  };
}

describe('migration 057: Slack thread catch-up marks', () => {
  it('adds columns only: no precheck and foreign keys on', () => {
    const migration = MIGRATIONS.find((m) => m.version === 57);
    expect(migration).toMatchObject({ version: 57, name: '057_slack_thread_catchup' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    expect(migration!.sql.replace(/--.*$/gm, '')).not.toMatch(/\b(DROP|DELETE|UPDATE|CREATE TABLE)\b/i);
  });

  it('stamps its own row once and adds the marks', () => {
    expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(57);
    const db = open(path);
    try {
      expect(count(db, 'SELECT count(*) n FROM schema_migrations WHERE version=57')).toBe(1);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      for (const [table, added] of Object.entries(ADDED))
        expect(columns(db, table)).toEqual(expect.arrayContaining(added));
    } finally {
      db.close();
    }
  });

  it('upgrades a 056 profile without moving a row: every mark starts empty', () => {
    const old = openAt(path, 56);
    let before: ReturnType<typeof snapshot>;
    try {
      seedAllSources(old);
      const a = activateSlackAt(old, {
        teamId: 'T0FIXTURE',
        userId: 'U0ME',
        teamName: 'Fixture Co',
        teamUrl: 'https://fixture.slack.com/',
        enterpriseId: null,
        windowDays: 365,
        now: 1,
      });
      upsertSlackCatalog(
        old,
        a.id,
        [catalogEntry('C1', 'channel', { latest: '1700000000.000100' }), catalogEntry('D1', 'im')],
        1,
      );
      old
        .prepare(
          "INSERT INTO slack_threads(account_id,conversation_id,thread_ts,subscribed,last_read) SELECT account_id,'C1','1700000000.000100',1,NULL FROM slack_accounts",
        )
        .run();
      before = snapshot(old);
      expect([before.accounts.length, before.conversations.length, before.threads.length]).toEqual([1, 2, 1]);
      for (const [table, added] of Object.entries(ADDED))
        for (const c of added) expect(columns(old, table)).not.toContain(c);
    } finally {
      old.close();
    }
    const reopened = openAt(path, 56);
    try {
      expect(applyMigrations(reopened, MIGRATIONS)).toEqual(MIGRATIONS.map((m) => m.version).filter((v) => v > 56));
    } finally {
      reopened.close();
    }
    const db = open(path);
    try {
      const after = snapshot(db);
      expect(after.records).toEqual(before.records);
      expect(after.conversations).toEqual(before.conversations);
      expect(after.threads).toEqual(before.threads);
      // 060 adds threads_failed_at and 093 adds emoji_checked_at on the way: they start empty too.
      expect(
        (after.accounts as Array<Record<string, unknown>>).map(
          ({ threads_checked_at, threads_until, threads_failed_at, emoji_checked_at, ...rest }) => {
            expect([threads_checked_at, threads_until, threads_failed_at, emoji_checked_at]).toEqual([
              null,
              null,
              null,
              null,
            ]);
            return rest;
          },
        ),
      ).toEqual(
        // 106 drops the Slack helper store id and keeps the store epoch as epoch.
        (before.accounts as Array<Record<string, unknown>>).map(({ store_id: _storeId, store_epoch, ...rest }) => ({
          ...rest,
          epoch: store_epoch,
        })),
      );
      expect(
        count(db, 'SELECT count(*) n FROM slack_threads WHERE latest_reply IS NOT NULL OR fetched_through IS NOT NULL'),
      ).toBe(0);
      expect(
        count(
          db,
          'SELECT count(*) n FROM slack_conversations WHERE swept_at IS NOT NULL OR sweep_status IS NOT NULL OR swept_through IS NOT NULL',
        ),
      ).toBe(0);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').pluck().get()).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('refuses a sweep status outside ok, unsupported and error', () => {
    const db = open(path);
    try {
      const a = activateSlack(db, {
        teamId: 'T0FIXTURE',
        userId: 'U0ME',
        teamName: 'Fixture Co',
        teamUrl: 'https://fixture.slack.com/',
        enterpriseId: null,
        windowDays: 365,
        now: 1,
      });
      upsertSlackCatalog(db, a.id, [catalogEntry('C1', 'channel')], 1);
      expect(() => db.prepare("UPDATE slack_conversations SET sweep_status='maybe'").run()).toThrow(/CHECK/);
      for (const status of ['ok', 'unsupported', 'error'])
        db.prepare('UPDATE slack_conversations SET sweep_status=?').run(status);
    } finally {
      db.close();
    }
  });
});
