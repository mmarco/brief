import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../index';
import { activateWhatsapp, createPairingStore } from './whatsappAccounts';

it('upgrades an owned prior-schema profile without changing its draft, staged file or revision', () => {
  const owned = mkdtempSync(join(tmpdir(), 'brief-wa-upgrade-'));
  const path = join(owned, 'profile.db');
  let db = open(path);
  try {
    const store = createPairingStore(db, 1);
    const account = activateWhatsapp(db, {
      e164: '+14155552699',
      storeId: store.store_id,
      ownJid: '14155552699@s.whatsapp.net',
      lowerBound: 0,
      now: 1,
    });
    db.prepare(
      "INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,created_at,updated_at) VALUES('old',?,'whatsapp',NULL,NULL,'saved',7,1,1)",
    ).run(account.id);
    db.prepare(
      "INSERT INTO chat_draft_files(id,draft_id,account_id,filename,bytes,digest,relative_path,generation,state) VALUES(?,?,?,'keep.txt',4,?,?,0,'ready')",
    ).run('a'.repeat(64), 'old', account.id, 'b'.repeat(64), `${account.id}/keep.txt`);
    for (const table of [
      'whatsapp_send_cancellations',
      'whatsapp_send_group_resolutions',
      'whatsapp_send_resumptions',
      'whatsapp_send_successors',
      'whatsapp_send_wire_requests',
      'whatsapp_created_group_catalog',
      'whatsapp_send_receipts',
      'whatsapp_send_upload_facts',
      'whatsapp_send_file_leases',
      'whatsapp_send_authorizations',
      'whatsapp_send_operations',
      'whatsapp_send_batches',
      'whatsapp_recipient_proofs',
      'whatsapp_draft_preparations',
    ])
      db.exec(`DROP TABLE ${table}`);
    db.prepare('DELETE FROM schema_migrations WHERE version=75').run();
    db.prepare('DELETE FROM schema_migrations WHERE version=74').run();
    db.close();
    db = open(path);
    expect(db.prepare('SELECT body,revision FROM chat_drafts WHERE id=?').get('old')).toEqual({
      body: 'saved',
      revision: 7,
    });
    expect(db.prepare('SELECT filename,state FROM chat_draft_files WHERE id=?').get('a'.repeat(64))).toEqual({
      filename: 'keep.txt',
      state: 'ready',
    });
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=74').get()).toEqual({ version: 74 });
    expect(db.prepare('SELECT version FROM schema_migrations WHERE version=75').get()).toEqual({ version: 75 });
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
  } finally {
    if (db.open) db.close();
    rmSync(owned, { recursive: true, force: true });
  }
});
