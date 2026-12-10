/**
 * Migration 093 (add-slack-custom-emoji-images, D3) on owned temporary profiles: the `slack_emoji` table and the
 * nullable `slack_accounts.emoji_checked_at` stamp. Additive: foreign keys on, no precheck, stamped once.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { LATEST_SCHEMA_VERSION, MIGRATIONS, open, ProfileTooNewError } from './index';
import { openAt } from './testing/openAt';
import { activateSlack, slackAccount } from './slack/slackAccounts';
import { activateSlackAt } from './testing/slack';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-slack-emoji-093-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const ACCOUNT = {
  teamId: 'T0ACME',
  userId: 'U0ME',
  teamName: 'Acme',
  teamUrl: 'https://acme.slack.com/',
  enterpriseId: null,
  windowDays: 90,
  now: Date.UTC(2026, 10, 1),
};

describe('migration 093: slack custom emoji', () => {
  it('upgrades 092 additively and keeps the Slack account', () => {
    const migration = MIGRATIONS.find((m) => m.version === 93);
    expect(migration).toMatchObject({ version: 93, name: '093_slack_emoji' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const old = openAt(path, 92);
    const { id } = activateSlackAt(old, ACCOUNT);
    old.close();

    const db = open(path);
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=93').get()).toEqual({ n: 1 });
      expect(slackAccount(db, id)).toMatchObject({ team_id: 'T0ACME', emoji_checked_at: null });
      const columns = db.prepare('SELECT name, "notnull" nn FROM pragma_table_info(\'slack_emoji\')').all();
      expect(columns).toEqual([
        { name: 'account_id', nn: 1 },
        { name: 'name', nn: 1 },
        { name: 'alias_for', nn: 0 },
        { name: 'url', nn: 0 },
        { name: 'image_id', nn: 0 },
        { name: 'relative_path', nn: 0 },
        { name: 'content_type', nn: 0 },
        { name: 'animated', nn: 1 },
        { name: 'state', nn: 1 },
        { name: 'failure', nn: 0 },
        { name: 'attempts', nn: 1 },
        { name: 'listed', nn: 1 },
        { name: 'updated_at', nn: 1 },
      ]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('keeps image ids unique, bounds the state and the type, and deletes rows with the account', () => {
    const db = open(path);
    try {
      const { id } = activateSlack(db, ACCOUNT);
      const add = db.prepare(
        "INSERT INTO slack_emoji(account_id,name,url,image_id,relative_path,state,content_type,updated_at) VALUES(?,?,'https://emoji.slack-edge.com/a.png',?,?,?,?,1)",
      );
      add.run(id, 'a', 'a'.repeat(32), 'x/a.png', 'held', 'image/png');
      expect(() => add.run(id, 'b', 'a'.repeat(32), 'x/b.png', 'held', 'image/png')).toThrow(/UNIQUE/);
      expect(() => add.run(id, 'c', null, null, 'done', null)).toThrow(/CHECK/);
      expect(() => add.run(id, 'd', 'd'.repeat(32), 'x/d.svg', 'held', 'image/svg+xml')).toThrow(/CHECK/);
      expect(() => add.run(id, 'f', 'F'.repeat(32), 'x/f.png', 'held', 'image/png')).toThrow(/CHECK/);
      expect(() => add.run('no-such-account', 'e', null, null, 'pending', null)).toThrow(/FOREIGN KEY/);
      db.prepare('DELETE FROM source_accounts WHERE id=?').run(id);
      expect(db.prepare('SELECT count(*) n FROM slack_emoji').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('refuses a profile one version newer', () => {
    open(path).close();
    const raw = new Database(path);
    raw.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,1)').run(LATEST_SCHEMA_VERSION + 1);
    raw.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
  });
});
