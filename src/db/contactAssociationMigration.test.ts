import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS } from './index';
import { ensureSourceAccount } from './source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from './source/sourceRecords';
import { migrationsUpTo } from './testing/openAt';

it('creates independent card provenance and rejects a mismatched participant Contact', () => {
  // The participant table existed from 024 until 043 dropped it (read-contacts-through-identities).
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  applyMigrations(db, migrationsUpTo(42));
  try {
    const cards = [
      ['apple-contacts', 'apple-a'],
      ['apple-contacts', 'apple-b'],
      ['google-contacts', 'google-a'],
    ] as const;
    for (const [source, key] of cards) {
      const account = ensureSourceAccount(db, source, source);
      const record: SourceRecord = {
        id: key,
        account_id: account.id,
        native_key: key,
        kind: source,
        revision: 1,
        input_hash: '',
        payload_hash: '',
        normalization_version: 1,
        state: 'live',
      };
      putSourceRecord(db, record);
      db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(
        `person-${key}`,
        key,
      );
      db.prepare('INSERT INTO contact_source_cards VALUES(?,?,?,?,?,?,?,?)').run(
        key,
        account.id,
        source,
        `person-${key}`,
        key,
        1,
        0,
        1,
      );
      db.prepare('INSERT INTO contact_card_identifiers VALUES(?,?,?,?,?)').run(key, 0, 'phone', '+15555550100', 1);
    }
    expect(
      db.prepare("SELECT count(*) n FROM contact_card_identifiers WHERE normalized_value='+15555550100'").get(),
    ).toEqual({ n: 3 });
    const account = ensureSourceAccount(db, 'gmail', 'mail');
    putSourceRecord(db, {
      id: 'message',
      account_id: account.id,
      native_key: 'message',
      kind: 'gmail',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    });
    db.prepare(
      "INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation) VALUES('message',0,'sender','phone','(555) 555-0100','+15555550100','work',1,0)",
    ).run();
    for (const [, key] of cards)
      db.prepare('INSERT INTO source_participant_contacts VALUES(?,?,?,?,?,?)').run(
        'message',
        0,
        key,
        `person-${key}`,
        1,
        1,
      );
    expect(db.prepare("SELECT count(*) n FROM source_participant_contacts WHERE record_id='message'").get()).toEqual({
      n: 3,
    });
    expect(() =>
      db
        .prepare('INSERT INTO source_participant_contacts VALUES(?,?,?,?,?,?)')
        .run('message', 0, 'apple-a', 'person-google-a', 1, 1),
    ).toThrow();
  } finally {
    db.close();
  }
});

it('upgrades legacy Contacts without claiming source provenance or changing user groups', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 23),
    );
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy',1,1)").run();
    db.prepare("INSERT INTO groups(id,name,origin,created_at,updated_at) VALUES('group','Friends','user',1,1)").run();
    db.prepare("INSERT INTO group_contacts(group_id,contact_id) VALUES('group','legacy')").run();
    // Stops at 034: 035 later drops groups and legacy-only Contacts.
    expect(applyMigrations(db, migrationsUpTo(34))).toEqual([24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34]);
    expect(db.prepare("SELECT id FROM contacts WHERE id='legacy'").get()).toEqual({ id: 'legacy' });
    expect(db.prepare("SELECT contact_id FROM group_contacts WHERE group_id='group'").get()).toEqual({
      contact_id: 'legacy',
    });
    expect(db.prepare('SELECT count(*) n FROM contact_source_cards').get()).toEqual({ n: 0 });
    expect(applyMigrations(db, migrationsUpTo(34))).toEqual([]);
  } finally {
    db.close();
  }
});
