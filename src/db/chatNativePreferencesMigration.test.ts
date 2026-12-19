import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyMigrations, MIGRATIONS, open, openReadOnly, ProfileVersionMismatchError } from './index';

describe('Chat native preference upgrade', () => {
  it('preserves retained catalogs and local favorites, starts unknown, reopens and cascades account cleanup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-chat-preferences-'));
    const path = join(dir, 'brief.db');
    let db = new Database(path);
    try {
      db.pragma('journal_mode=WAL');
      db.pragma('foreign_keys=ON');
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 62),
      );
      for (const source of ['whatsapp', 'slack'])
        db.prepare('INSERT INTO source_accounts(id,source,account_key) VALUES(?,?,?)').run(source, source, source);
      db.prepare(
        "INSERT INTO whatsapp_chats(account_id,chat_jid,kind,name) VALUES('whatsapp','chat','direct','Retained')",
      ).run();
      db.prepare(
        "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,starred,muted,updated_at) VALUES('slack','C','channel','Starred',1,1,1)",
      ).run();
      db.prepare(
        "INSERT INTO chat_favorites(id,target_key,kind,account_id,source,conversation_id,created_at) VALUES('favorite','target','conversation','whatsapp','whatsapp','chat',1)",
      ).run();
      // A readonly current build cannot quietly read a profile not yet upgraded.
      expect(() => openReadOnly(path)).toThrow(ProfileVersionMismatchError);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([
        63, 64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90,
        91, 92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114,
        115, 116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
      ]);
      expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
      expect(db.prepare('SELECT name,mute_state,mute_until,preferences_acquired_at FROM whatsapp_chats').get()).toEqual(
        { name: 'Retained', mute_state: null, mute_until: null, preferences_acquired_at: null },
      );
      expect(db.prepare('SELECT starred,muted,preferences_acquired_at FROM slack_conversations').get()).toEqual({
        starred: 1,
        muted: 1,
        preferences_acquired_at: null,
      });
      expect(db.prepare('SELECT id FROM chat_favorites').get()).toEqual({ id: 'favorite' });
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      db.close();
      db = open(path);
      db.prepare("DELETE FROM source_accounts WHERE id='whatsapp'").run();
      expect(db.prepare('SELECT * FROM whatsapp_chats').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM chat_favorites').all()).toEqual([]);
      expect(db.prepare('SELECT starred,muted FROM slack_conversations').get()).toEqual({ starred: 1, muted: 1 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
