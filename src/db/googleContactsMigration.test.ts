import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS } from './index';
import { ensureSourceAccount, getSourceConnection, setSourceEnabled } from './source/sourceAccounts';
import { SOURCE_KINDS } from '../source/contract';

it('upgrades a populated version-18 profile additively without activating Google Contacts', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  try {
    applyMigrations(
      db,
      MIGRATIONS.filter((m) => m.version <= 18),
    );
    const gmail = ensureSourceAccount(db, 'gmail', 'person@example.test');
    const apple = ensureSourceAccount(db, 'apple-contacts', 'contacts-store:local-unified-v1');
    const calendar = ensureSourceAccount(db, 'google-calendar', 'person@example.test');
    // Kinds a version-31 profile knows: WhatsApp's row arrives with 041, Obsidian's with 049, Slack's with 055,
    // Outlook Mail's with 072.
    const known = SOURCE_KINDS.filter(
      (source) =>
        source !== 'whatsapp' &&
        source !== 'obsidian' &&
        source !== 'google-drive' &&
        source !== 'slack' &&
        source !== 'outlook-mail' &&
        source !== 'teams',
    );
    const siblingIds = known
      .filter((source) => source !== 'google-contacts')
      .map((source) => ensureSourceAccount(db, source, `test-${source}`).id);
    setSourceEnabled(db, gmail.id, true);
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('person','Person',1,1)").run();
    db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('saved','Saved chat',1,1)").run();
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('card',?,'native-card','apple-contacts',1,'input',1,'payload','live')`,
    ).run(apple.id);
    db.prepare(
      `INSERT INTO apple_contacts_cards(record_id,account_id,native_key,context,display_name,fields_json,payload_json,normalized_body,normalized_preview,normalized_status)
      VALUES('card',?,'native-card','personal','Apple','{}','{}','','','source-empty')`,
    ).run(apple.id);

    // 020 (Apple Calendar) is additive and applies to the same profile.
    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 31),
      ),
    ).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31]);
    expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM source_accounts WHERE source='google-contacts'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT display_name FROM apple_contacts_cards WHERE record_id='card'").get()).toEqual({
      display_name: 'Apple',
    });
    expect(db.prepare("SELECT display_name FROM contacts WHERE id='person'").get()).toEqual({ display_name: 'Person' });
    expect(db.prepare("SELECT title FROM chats WHERE id='saved'").get()).toEqual({ title: 'Saved chat' });
    expect(getSourceConnection(db, gmail.id).enabled).toBe(1);
    expect(getSourceConnection(db, calendar.id).enabled).toBe(0);
    for (const id of siblingIds) expect(getSourceConnection(db, id).enabled).toBe(0);
    const added = ensureSourceAccount(db, 'google-contacts', 'person@example.test');
    expect(getSourceConnection(db, added.id).enabled).toBe(0);
    expect(
      (db.prepare('SELECT source FROM source_kinds ORDER BY source').all() as { source: string }[]).map(
        (r) => r.source,
      ),
    ).toEqual([...known].sort());
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
