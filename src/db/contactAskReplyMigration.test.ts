/**
 * Migration 087 (add-contact-ask-and-reply D146, D148) on an owned temporary profile: two new tables, the
 * links between saved Ask chats and Contacts and the reply channel the user chose per Contact, stamped once.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, open, type Db } from './index';

let dir: string, db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-contact-ask-087-'));
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('migration 087 adds the link and reply tables', () => {
  const migration = MIGRATIONS.find((m) => m.version === 87);
  expect(migration).toMatchObject({ version: 87, name: '087_contact_ask_and_reply' });
  expect(migration).not.toHaveProperty('foreignKeysOff');
  expect(migration).not.toHaveProperty('precheck');

  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('chat_contact_links','contact_reply_channels')",
    )
    .pluck()
    .all();
  expect(tables.sort()).toEqual(['chat_contact_links', 'contact_reply_channels']);
  expect(
    db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='chat_contact_links_contact'").pluck().get(),
  ).toBe('chat_contact_links_contact');
  expect(db.prepare('SELECT count(*) FROM schema_migrations WHERE version=87').pluck().get()).toBe(1);

  // Deleting a chat deletes its link.
  db.prepare("INSERT INTO chats(id,title,created_at,last_active_at) VALUES('c1','Q',1,1)").run();
  db.prepare("INSERT INTO chat_contact_links(chat_id,contact_id,linked_at) VALUES('c1','contact-a',2)").run();
  db.prepare("DELETE FROM chats WHERE id='c1'").run();
  expect(db.prepare('SELECT count(*) FROM chat_contact_links').pluck().get()).toBe(0);

  // One reply choice per Contact, source and account.
  const choose = db.prepare(
    "INSERT INTO contact_reply_channels(contact_id,source,account_id,address,draft_ref,chosen_at) VALUES('a','slack','acc','U1',NULL,?)",
  );
  choose.run(1);
  expect(() => choose.run(2)).toThrow(/UNIQUE|PRIMARY KEY/);
});
