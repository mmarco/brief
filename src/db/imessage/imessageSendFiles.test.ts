import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { ensureSourceAccount } from '../source/sourceAccounts';
import { acceptImessageBatch } from './imessageSendAttempts';
import { imessageFileLease, leaseImessageFiles } from './imessageSendFiles';
import { readyDraftFileAtPath } from '../chat/chatDraftFiles';

describe('iMessage attempt file leases', () => {
  let db: Db;
  let accountId: string;
  beforeEach(() => {
    db = open(':memory:');
    accountId = ensureSourceAccount(db, 'imessage', 'fixture:messages').id;
    db.prepare('UPDATE source_connections SET enabled=1 WHERE account_id=?').run(accountId);
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,body,revision,created_at,updated_at) VALUES(? ,?,'imessage','',1,1,1)",
    ).run('draft-one', accountId);
    db.prepare(
      `INSERT INTO chat_draft_files
      (id,draft_id,account_id,filename,bytes,digest,relative_path,generation,state,expected_device,expected_inode)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      'a'.repeat(64),
      'draft-one',
      accountId,
      'photo.jpg',
      16,
      'b'.repeat(64),
      `${accountId}/draft-one/photo.jpg`,
      0,
      'ready',
      3,
      4,
    );
  });
  afterEach(() => db.close());

  it('holds verified bytes after draft discard and blocks cleanup', () => {
    const file = { id: 'a'.repeat(64), filename: 'photo.jpg', bytes: 16, sha256: 'b'.repeat(64) };
    const batch = acceptImessageBatch(
      db,
      {
        accountId,
        draftId: 'draft-one',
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
    leaseImessageFiles(db, batch.id, [file]);
    const partId = batch.parts[0]!.id;
    expect(imessageFileLease(db, partId, file.id)?.digest).toBe(file.sha256);
    db.prepare("DELETE FROM chat_drafts WHERE id='draft-one'").run();
    expect(readyDraftFileAtPath(db, `${accountId}/draft-one/photo.jpg`)).toBe(true);
  });

  it('rejects a changed digest before leasing', () => {
    const file = { id: 'a'.repeat(64), filename: 'photo.jpg', bytes: 16, sha256: 'c'.repeat(64) };
    const batch = acceptImessageBatch(
      db,
      {
        accountId,
        draftId: 'draft-one',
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
    expect(() => leaseImessageFiles(db, batch.id, [file])).toThrow('imessage-file-not-ready');
  });
});
