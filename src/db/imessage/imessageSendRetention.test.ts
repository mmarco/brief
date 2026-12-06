import { afterEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { removeChatAccountState } from '../chat/chatRetention';
import { acceptImessageBatch, getImessageBatch } from './imessageSendAttempts';

let db: Db;
afterEach(() => db?.close());
it('Delete removes orphaned Messages work and stages inode-bound lease cleanup before the cascade', async () => {
  db = open(':memory:');
  const accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
  db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
  const file = { id: 'a'.repeat(64), filename: 'approved.txt', bytes: 5, sha256: 'b'.repeat(64) };
  const batch = acceptImessageBatch(
    db,
    {
      accountId,
      draftId: 'discarded-origin',
      revision: 1,
      accountGeneration: 0,
      storeIdentity: 'fixture-store',
      target: { kind: 'direct', address: '+14155550123' },
      service: 'imessage',
      body: '',
      files: [file],
    },
    1,
  );
  const path = `${accountId}/owned/approved.txt`;
  db.prepare(
    'INSERT INTO imessage_send_file_leases(part_id,file_id,account_id,relative_path,filename,bytes,digest,expected_device,expected_inode) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(batch.parts[0]!.id, file.id, accountId, path, file.filename, file.bytes, file.sha256, 11, 22);
  // Keep retains the only remaining private-file witness after origin discard.
  db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(accountId);
  expect(getImessageBatch(db, accountId, batch.id)?.id).toBe(batch.id);
  db.prepare("UPDATE source_connections SET phase='deleting' WHERE account_id=?").run(accountId);
  await removeChatAccountState(db, accountId);
  expect(getImessageBatch(db, accountId, batch.id)).toBeNull();
  expect(db.prepare('SELECT count(*) n FROM imessage_send_file_leases').get()).toEqual({ n: 0 });
  expect(
    db
      .prepare('SELECT relative_path,expected_device,expected_inode FROM chat_draft_file_cleanup WHERE account_id=?')
      .all(accountId),
  ).toEqual([{ relative_path: path, expected_device: 11, expected_inode: 22 }]);
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
});
