import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applyMigrations,
  MIGRATIONS,
  open,
  openReadOnly,
  ProfileVersionMismatchError,
  readProfileVersion,
} from './index';
import { openAt } from './testing/openAt';
import { seedRecord } from './rag/testing';
it('upgrades catalog identities without touching source records, favorites or account-owned preparation; reopens and cascades', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-slack-members-')),
    path = join(dir, 'brief.db');
  let db = openAt(path, 63);
  try {
    const record = seedRecord(db, 'slack', 'held');
    db.prepare(
      "INSERT INTO slack_conversations(account_id,conversation_id,kind,name,starred,muted,updated_at) VALUES(?,'GTEST','mpim','Custom',1,1,7)",
    ).run(record.account_id);
    db.prepare(
      "INSERT INTO chat_favorites(id,target_key,kind,account_id,source,conversation_id,created_at) VALUES('f','key','conversation',?,'slack','GTEST',8)",
    ).run(record.account_id);
    const messages = db.prepare('SELECT * FROM slack_messages').all(),
      records = db.prepare('SELECT * FROM source_records').all();
    expect(() => openReadOnly(path)).toThrow(ProfileVersionMismatchError);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([
      64, 65, 66, 67, 68, 69, 70, 71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91,
      92, 93, 94, 95, 96, 97, 98, 99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115,
      116, 117, 118, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
    ]);
    expect(
      db.prepare('SELECT member_ids_json,members_acquired_at,starred,muted FROM slack_conversations').get(),
    ).toEqual({ member_ids_json: null, members_acquired_at: null, starred: 1, muted: 1 });
    expect(db.prepare('SELECT * FROM slack_messages').all()).toEqual(messages);
    expect(db.prepare('SELECT * FROM source_records').all()).toEqual(records);
    expect(db.prepare('SELECT id FROM chat_favorites').pluck().get()).toBe('f');
    db.prepare("UPDATE slack_conversations SET member_ids_json='[]',members_acquired_at=9").run();
    db.close();
    db = open(path);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    expect(readProfileVersion(path)).toBe(132); // immutable old-build guard refuses a version above 63
    expect(db.prepare('SELECT member_ids_json,members_acquired_at FROM slack_conversations').get()).toEqual({
      member_ids_json: '[]',
      members_acquired_at: 9,
    });
    db.prepare('DELETE FROM source_accounts WHERE id=?').run(record.account_id);
    expect(db.prepare('SELECT * FROM slack_conversations').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM chat_favorites').all()).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
