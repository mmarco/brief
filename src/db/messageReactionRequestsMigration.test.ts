/**
 * Migration 095 (add-emoji-reactions-and-picker, D1) on owned temporary profiles: the `message_reaction_requests`
 * journal. Additive: foreign keys on, no precheck, stamped once.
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
  dir = mkdtempSync(join(tmpdir(), 'brief-reaction-requests-095-'));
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

describe('migration 095: message reaction requests', () => {
  it('upgrades 094 additively and keeps the Slack account', () => {
    const migration = MIGRATIONS.find((m) => m.version === 95);
    expect(migration).toMatchObject({ version: 95, name: '095_message_reaction_requests' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const old = openAt(path, 94);
    const { id } = activateSlackAt(old, ACCOUNT);
    old.close();

    const db = open(path);
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=95').get()).toEqual({ n: 1 });
      expect(slackAccount(db, id)).toMatchObject({ team_id: 'T0ACME' });
      const columns = db
        .prepare('SELECT name, "notnull" nn FROM pragma_table_info(\'message_reaction_requests\')')
        .all();
      expect(columns).toEqual([
        { name: 'id', nn: 1 },
        { name: 'source', nn: 1 },
        { name: 'account_id', nn: 1 },
        { name: 'generation', nn: 1 },
        { name: 'record_id', nn: 1 },
        { name: 'emoji', nn: 1 },
        { name: 'action', nn: 1 },
        { name: 'authorization_id', nn: 1 },
        { name: 'request_digest', nn: 1 },
        { name: 'state', nn: 1 },
        { name: 'reason', nn: 0 },
        { name: 'created_at', nn: 1 },
        { name: 'updated_at', nn: 1 },
      ]);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('refuses a second unresolved request for one record and emoji, and allows one over a failed row', () => {
    const db = open(path);
    try {
      const { id } = activateSlack(db, ACCOUNT);
      const add = db.prepare(
        `INSERT INTO message_reaction_requests(id,source,account_id,generation,record_id,emoji,action,authorization_id,
           request_digest,state,reason,created_at,updated_at) VALUES(?,'slack',?,0,'record-1',?,'add',?,'digest',?,?,1,1)`,
      );
      add.run('r1', id, '+1', 'auth-1', 'accepted', null);
      expect(() => add.run('r2', id, '+1', 'auth-2', 'accepted', null)).toThrow(/UNIQUE/);
      expect(() => add.run('r2', id, '+1', 'auth-2', 'dispatching', null)).toThrow(/UNIQUE/);
      expect(() => add.run('r2', id, '+1', 'auth-2', 'unconfirmed', null)).toThrow(/UNIQUE/);
      add.run('r3', id, 'tada', 'auth-3', 'accepted', null);

      db.prepare("UPDATE message_reaction_requests SET state='failed',reason='archived' WHERE id='r1'").run();
      add.run('r4', id, '+1', 'auth-4', 'accepted', null);
      expect(db.prepare('SELECT count(*) n FROM message_reaction_requests').get()).toEqual({ n: 3 });

      expect(() => add.run('r5', id, 'x', 'auth-5', 'confirmed', null)).toThrow(/CHECK/);
      expect(() =>
        db
          .prepare(
            `INSERT INTO message_reaction_requests(id,source,account_id,generation,record_id,emoji,action,authorization_id,
               request_digest,state,created_at,updated_at) VALUES('r6','imessage',?,0,'record-1','y','add','auth-6','d','accepted',1,1)`,
          )
          .run(id),
      ).toThrow(/CHECK/);
      expect(() => add.run('r7', id, 'z', 'auth-4', 'accepted', null)).toThrow(/UNIQUE/);
      expect(() => add.run('r8', 'no-such-account', 'w', 'auth-8', 'accepted', null)).toThrow(/FOREIGN KEY/);
      db.prepare('DELETE FROM source_accounts WHERE id=?').run(id);
      expect(db.prepare('SELECT count(*) n FROM message_reaction_requests').get()).toEqual({ n: 0 });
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
