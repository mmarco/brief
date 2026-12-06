/**
 * Migration 094 (fix-chat-hidden-accounts, D1) on owned temporary profiles: `chat_navigation_state` saves the accounts
 * the user hid (`hidden_accounts_json`) in place of the accounts that were shown (`accounts_json`). The old list is
 * discarded, not converted: it cannot tell an account hidden on purpose from one connected later.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, open } from './index';
import { openAt } from './testing/openAt';

let dir: string, path: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-chat-hidden-094-'));
  path = join(dir, 'brief.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('migration 094: chat hidden accounts', () => {
  it('replaces the shown-account list with an empty hidden list and keeps the sources and mode', () => {
    const migration = MIGRATIONS.find((m) => m.version === 94);
    expect(migration).toMatchObject({ version: 94, name: '094_chat_hidden_accounts' });
    expect(migration).not.toHaveProperty('foreignKeysOff');
    expect(migration).not.toHaveProperty('precheck');
    const old = openAt(path, 93);
    old
      .prepare('INSERT INTO chat_navigation_state VALUES(1,?,?,?)')
      .run('chat', '["whatsapp","imessage","slack"]', '["a","b"]');
    old.close();

    const db = open(path);
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=94').get()).toEqual({ n: 1 });
      expect(db.prepare("SELECT name FROM pragma_table_info('chat_navigation_state')").pluck().all()).toEqual([
        'singleton',
        'mode',
        'sources_json',
        'hidden_accounts_json',
      ]);
      expect(db.prepare('SELECT * FROM chat_navigation_state').all()).toEqual([
        { singleton: 1, mode: 'chat', sources_json: '["whatsapp","imessage","slack"]', hidden_accounts_json: '[]' },
      ]);
    } finally {
      db.close();
    }
  });

  it('upgrades a profile that never saved a Chat scope', () => {
    openAt(path, 93).close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) FROM chat_navigation_state').pluck().get()).toBe(0);
    } finally {
      db.close();
    }
  });
});
