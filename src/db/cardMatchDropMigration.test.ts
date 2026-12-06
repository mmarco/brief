/** Migration 043 (read-contacts-through-identities) on an owned temporary profile at 041. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from './index';
import { openAt } from './testing/openAt';
import { indexAll, seedRecord } from './rag/testing';
import { stepContactProjection } from './contacts/contactProjection';
import { mergeContacts } from './contacts/contactDecisions';
import { createChatWithFirstTurn } from './ask/chats';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tableExists = (db: Db, name: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);

/** Everything 042 and 043 must leave alone (search_key is 042's new column, so it is not read). */
function preserved(db: Db): Record<string, unknown> {
  const all = (sql: string): unknown => db.prepare(sql).all();
  return {
    records: all('SELECT id,account_id,kind,revision,state FROM source_records ORDER BY id'),
    cards: all('SELECT record_id,contact_id,projected_name FROM contact_source_cards ORDER BY 1'),
    cardIdentifiers: all('SELECT * FROM contact_card_identifiers ORDER BY 1,2'),
    parties: all(
      'SELECT record_id,ordinal,identity_kind,identity_value FROM source_participant_identifiers ORDER BY 1,2',
    ),
    identities:
      all(`SELECT identity_kind,identity_value,contact_id,display_name,name_source,name_key,entity_kind,attached_rule,
      attached_to_kind,attached_to_value FROM contact_identities ORDER BY 1,2`),
    contacts: all('SELECT id,display_name,created_at FROM contacts ORDER BY id'),
    decisions: all('SELECT * FROM contact_decisions ORDER BY 1,2,3,4'),
    redirects: all('SELECT old_contact_id,contact_id FROM contact_id_redirects ORDER BY 1'),
    chats: all('SELECT id,title FROM chats ORDER BY id'),
    rag: all('SELECT record_id,revision FROM rag_documents ORDER BY 1'),
    chunks: all('SELECT id,record_id,seq FROM rag_chunks ORDER BY id'),
  };
}

describe('migration 043: drop the card-match table and its queue', () => {
  it('drops both tables from a populated 041 profile and changes nothing else', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-043-'));
    dirs.push(dir);
    const path = join(dir, 'brief.db');
    const old = openAt(path, 41);
    await stepContactProjection(old, 'US');
    seedRecord(old, 'apple-contacts', 'ana', {
      edit: (p) => {
        if (p.source === 'apple-contacts') {
          p.displayName = 'Ana Costa';
          p.identifiers = [{ kind: 'email', label: 'work', value: 'ana@work.test', normalizedValue: 'ana@work.test' }];
        }
      },
    });
    seedRecord(old, 'gmail', 'from-ana', {
      edit: (p) => {
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: 'ana@work.test' }];
      },
    });
    seedRecord(old, 'gmail', 'from-home', {
      edit: (p) => {
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: 'ana@home.test' }];
      },
    });
    await indexAll(old);
    for (let i = 0; i < 20; i++) await stepContactProjection(old, 'US');
    const contactOf = (value: string) =>
      old.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
    mergeContacts(old, contactOf('ana@work.test'), contactOf('ana@home.test'), 5000);
    createChatWithFirstTurn(old, { question: 'What did Ana say?' }, 6000);
    // Rows an older build left in the two tables.
    old
      .prepare('INSERT INTO source_participant_contacts VALUES(?,?,?,?,?,?)')
      .run('gmail:from-ana', 0, 'apple-contacts:ana', contactOf('ana@work.test'), 1, 1);
    old
      .prepare(
        "INSERT INTO contact_identifier_reconcile(kind,normalized_value,after_record_id,queued_at) VALUES('email','ana@work.test','',1)",
      )
      .run();
    const before = preserved(old);
    old.close();

    const db = open(path);
    try {
      expect(
        db.prepare('SELECT version FROM schema_migrations WHERE version IN (42,43) ORDER BY 1').pluck().all(),
      ).toEqual([42, 43]);
      expect(tableExists(db, 'source_participant_contacts')).toBe(false);
      expect(tableExists(db, 'contact_identifier_reconcile')).toBe(false);
      expect(preserved(db)).toEqual(before);
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  });
});
