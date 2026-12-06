/** Migration 042 (read-contacts-through-identities) on owned temporary profiles. */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from './index';
import { openAt } from './testing/openAt';
import { fillSearchKeys } from './contacts/contactIdentities';
import { searchKeyFor } from './contacts/contactIdentityNames';
import { contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { seedRecord } from './rag/testing';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const profile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-042-'));
  dirs.push(dir);
  return join(dir, 'brief.db');
};

describe('migration 042: identity search keys', () => {
  it('gives a fresh profile the column, stamped', () => {
    const db = open(profile());
    try {
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=42').get()).toEqual({ n: 1 });
      expect((db.pragma('table_info(contact_identities)') as { name: string }[]).map((c) => c.name)).toContain(
        'search_key',
      );
    } finally {
      db.close();
    }
  });

  it('adds a NULL key to every identity of a 041 profile and changes nothing else, then fills the keys in pages', () => {
    const path = profile();
    const old = openAt(path, 41);
    old
      .prepare(
        "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('c1','Ana Costa',1,1),('c2','bob@example.test',2,2)",
      )
      .run();
    old
      .prepare(
        `INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,name_key,first_seen_at,updated_at)
      VALUES('email','ana@work.test','c1','Ana Costa','record','ana costa',1,1),('phone','+14155551234','c1',NULL,'none',NULL,1,1),
            ('email','bob@example.test','c2',NULL,'none',NULL,2,2)`,
      )
      .run();
    const rows = (db: typeof old) =>
      db
        .prepare(
          `SELECT identity_kind,identity_value,contact_id,display_name,name_source,name_key,entity_kind,
      attached_rule,first_seen_at,updated_at FROM contact_identities ORDER BY identity_kind,identity_value`,
        )
        .all();
    const before = { identities: rows(old), contacts: old.prepare('SELECT * FROM contacts ORDER BY id').all() };
    old.close();
    const db = open(path);
    try {
      expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=42').get()).toEqual({ n: 1 });
      expect({ identities: rows(db), contacts: db.prepare('SELECT * FROM contacts ORDER BY id').all() }).toEqual(
        before,
      );
      expect(db.prepare('SELECT count(*) n FROM contact_identities WHERE search_key IS NOT NULL').get()).toEqual({
        n: 0,
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);

      // The fill pages through them and changes no other column.
      expect(fillSearchKeys(db, 2)).toBe(2);
      expect(db.prepare('SELECT count(*) n FROM contact_identities WHERE search_key IS NULL').get()).toEqual({ n: 1 });
      expect(fillSearchKeys(db, 2)).toBe(1);
      expect(fillSearchKeys(db)).toBe(0);
      expect(rows(db)).toEqual(before.identities);
      expect(
        db.prepare("SELECT search_key FROM contact_identities WHERE identity_value='ana@work.test'").pluck().get(),
      ).toBe(searchKeyFor({ kind: 'email', value: 'ana@work.test' }, 'Ana Costa'));
    } finally {
      db.close();
    }
  });

  it('fills missing keys during the Contact pass, counting them as pending until done', async () => {
    const db = open(':memory:');
    try {
      await stepContactProjection(db, 'US');
      for (const [key, from] of [
        ['m1', 'ana@work.test'],
        ['m2', 'bob@example.test'],
      ] as const)
        seedRecord(db, 'gmail', key, {
          edit: (p) => {
            if (p.source === 'gmail')
              p.participants = [{ role: 'sender', kind: 'email', value: from, name: 'Someone Here' }];
          },
        });
      for (let i = 0; i < 10; i++) await stepContactProjection(db, 'US');
      const snapshot = db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all();
      db.prepare('UPDATE contact_identities SET search_key=NULL').run();
      expect(contactProjectionStatus(db).pending).toBeGreaterThan(0);
      await stepContactProjection(db, 'US');
      expect(contactProjectionStatus(db).pending).toBe(0);
      expect(db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all()).toEqual(
        snapshot,
      );
    } finally {
      db.close();
    }
  });
});
