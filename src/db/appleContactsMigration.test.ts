import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from './index';
import { ensureSourceAccount, getSourceConnection } from './source/sourceAccounts';
import { openAt } from './testing/openAt';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('adds 018 to a populated profile without activating Contacts or altering other records', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-018-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  // A profile of the 018 era still had legacy contact identifiers, which 035
  // later drops, so this upgrade stops at 034.
  const db = openAt(path, 34);
  const mail = ensureSourceAccount(db, 'gmail', 'person@example.test');
  db.prepare(
    `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
    VALUES('mail-record',?,'m-1','gmail',1,'input',1,'payload','live')`,
  ).run(mail.id);
  db.prepare(
    `INSERT INTO gmail_messages(record_id,account_id,message_id,timestamp,context,title,body,body_format,body_status,normalized_body,normalized_preview,normalized_status)
    VALUES('mail-record',?,'m-1',1,'work','subject','body','text','ok','body','body','ok')`,
  ).run(mail.id);
  db.prepare(`INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('person','Person',1,1)`).run();
  db.prepare(`INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved conversation',1,1)`).run();
  db.prepare(
    `INSERT INTO contact_identifiers(contact_id,kind,value,source) VALUES('person','email','person@example.test','gmail')`,
  ).run();
  db.exec(`DROP TABLE apple_contacts_account_state;
    DROP TABLE apple_contacts_card_identifiers;
    DROP TABLE apple_contacts_cards;
    DELETE FROM schema_migrations WHERE version=18;`);
  db.close();

  const upgraded = openAt(path, 34, (versions) => expect(versions).toEqual([18]));
  try {
    expect(upgraded.prepare('SELECT id FROM source_records WHERE id=?').get('mail-record')).toEqual({
      id: 'mail-record',
    });
    expect(upgraded.prepare('SELECT body FROM gmail_messages WHERE record_id=?').get('mail-record')).toEqual({
      body: 'body',
    });
    expect(upgraded.prepare('SELECT display_name FROM contacts WHERE id=?').get('person')).toEqual({
      display_name: 'Person',
    });
    expect(upgraded.prepare('SELECT title FROM chats WHERE id=?').get('saved')).toEqual({
      title: 'Saved conversation',
    });
    expect(upgraded.prepare('SELECT value FROM contact_identifiers WHERE contact_id=?').get('person')).toEqual({
      value: 'person@example.test',
    });
    expect(upgraded.prepare('SELECT count(*) AS n FROM apple_contacts_cards').get()).toEqual({ n: 0 });
    expect(upgraded.prepare("SELECT count(*) AS n FROM source_accounts WHERE source='apple-contacts'").get()).toEqual({
      n: 0,
    });
    const contacts = ensureSourceAccount(upgraded, 'apple-contacts', 'contacts-store:local-unified-v1');
    expect(getSourceConnection(upgraded, contacts.id).enabled).toBe(0);
    expect(upgraded.pragma('foreign_key_check')).toEqual([]);
  } finally {
    upgraded.close();
  }
});

it('enforces card identity and ordered labeled identifiers independently of canonical Contacts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-018-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', 'fixture:contacts-v1');
    db.prepare(`INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('person','Person',1,1)`).run();
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('card',?,'native-1','apple-contacts',1,'input',1,'payload','live')`,
    ).run(account.id);
    db.prepare(
      `INSERT INTO apple_contacts_cards(record_id,account_id,native_key,context,display_name,fields_json,payload_json,normalized_body,normalized_preview,normalized_status)
      VALUES('card',?,'native-1','personal','Person','{}','{}','','','source-empty')`,
    ).run(account.id);
    const insert =
      db.prepare(`INSERT INTO apple_contacts_card_identifiers(record_id,ordinal,kind,label,raw_value,normalized_value)
      VALUES('card',?,'phone',?,?,'+14155550100')`);
    insert.run(0, 'home', '(415) 555-0100');
    insert.run(1, 'other', '+1 415 555 0100');
    expect(db.prepare('SELECT label FROM apple_contacts_card_identifiers ORDER BY ordinal').all()).toEqual([
      { label: 'home' },
      { label: 'other' },
    ]);
    expect(() => insert.run(1, null, 'duplicate ordinal')).toThrow();
    expect(() =>
      db
        .prepare(
          `INSERT INTO apple_contacts_cards(record_id,account_id,native_key,context,display_name,fields_json,payload_json,normalized_body,normalized_preview,normalized_status)
      VALUES('missing',?,'native-1','personal','Person','{}','{}','','','source-empty')`,
        )
        .run(account.id),
    ).toThrow();
    expect(db.prepare("SELECT count(*) AS n FROM contacts WHERE id='person'").get()).toEqual({ n: 1 });
    expect(
      db
        .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='apple_contacts_card_contacts'")
        .get(),
    ).toEqual({ n: 0 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
