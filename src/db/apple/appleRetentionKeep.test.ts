import { expect, it } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from '../source/sourceAccounts';
import { keepAppleContactsData, appleContactsAccounts } from './appleContactsLifecycle';
import { keepAppleNotesData } from './appleNotes';
import { keepAppleMailData } from './appleMailAccounts';

it('keep fences three Apple source acquisitions without deleting retained records or credentials', () => {
  const db = open(':memory:');
  try {
    const card = ensureSourceAccount(db, 'apple-contacts', 'store');
    const notes = ensureSourceAccount(db, 'apple-notes', 'note-store');
    const mail = ensureSourceAccount(db, 'apple-mail', 'mail-store');
    db.prepare(
      "INSERT INTO apple_notes_stores(epoch,path,device,inode,active) VALUES('note-epoch','/tmp/n','1','1',1)",
    ).run();
    db.prepare("INSERT INTO apple_notes_accounts(account_id,epoch,native_key) VALUES(?,'note-epoch','n')").run(
      notes.id,
    );
    db.prepare("INSERT INTO apple_mail_stores(epoch,path,device,inode) VALUES('mail-epoch','/tmp/m','1','1')").run();
    db.prepare("INSERT INTO apple_mail_accounts(account_id,epoch,authority) VALUES(?,'mail-epoch','mailbox')").run(
      mail.id,
    );
    for (const a of [card, notes, mail]) {
      setSourceEnabled(db, a.id, true);
      db.prepare(
        "INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,payload_hash,normalization_version,state) VALUES(?,?,?,?,1,'i','p',1,'live')",
      ).run(a.id, a.id, 'native', a.source);
    }
    const before = [card, notes, mail].map((a) => getSourceConnection(db, a.id).generation);
    keepAppleContactsData(db);
    keepAppleNotesData(db);
    keepAppleMailData(db);
    for (const [i, a] of [card, notes, mail].entries()) {
      expect(getSourceConnection(db, a.id)).toMatchObject({ enabled: 0, phase: 'idle', generation: before[i]! + 1 });
      expect(db.prepare('SELECT state FROM source_records WHERE id=?').get(a.id)).toEqual({ state: 'live' });
    }
    expect(appleContactsAccounts(db)[0]?.cleanup_phase).toBe('idle');
    expect(db.prepare('SELECT count(*) n FROM apple_notes_disconnect_pending').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM apple_mail_disconnect_pending').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});
