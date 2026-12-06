/**
 * Migration 033: the consolidation tables are additive and derived-only.
 * An upgrade must not touch a source record, an account, a cursor or a
 * checkpoint, and must not invent a Contact.
 */
import { expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { applyMigrations, MIGRATIONS } from './index';
import { migrationsUpTo } from './testing/openAt';

const upTo = (db: Database.Database, version: number): number[] => {
  db.pragma('foreign_keys=ON');
  return applyMigrations(
    db,
    MIGRATIONS.filter((m) => m.version <= version),
  );
};
const tables = (db: Database.Database): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as { name: string }[]).map(
    (r) => r.name,
  );
const rows = (db: Database.Database, sql: string): unknown[] => db.prepare(sql).all();

it('upgrades a 032 profile additively, leaving source data and cursors untouched', () => {
  const db = new Database(':memory:');
  try {
    upTo(db, 32);
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('acct','gmail','mail@example.com',NULL)",
    ).run();
    db.prepare("INSERT INTO source_connections(account_id,connection_operation_id) VALUES('acct','op')").run();
    db.prepare("INSERT INTO source_checkpoints VALUES('acct','stream','{}')").run();
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,payload_hash,normalization_version,state)
   VALUES('rec','acct','native','gmail',1,'i','p',1,'live')`,
    ).run();
    db.prepare(
      `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_context,source_revision,connection_generation)
   VALUES('rec',0,'sender','email','Ana <ana@example.com>','ana@example.com','work',1,0)`,
    ).run();
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy',1,1)").run();
    const before = {
      accounts: rows(db, 'SELECT * FROM source_accounts'),
      records: rows(db, 'SELECT * FROM source_records'),
      parties: rows(
        db,
        'SELECT record_id,ordinal,role,kind,value,normalized_value FROM source_participant_identifiers',
      ),
      checkpoints: rows(db, 'SELECT * FROM source_checkpoints'),
    };

    // 034 (link-trimming reindex) follows in the same upgrade; it only clears
    // derived rag_* rows, which this test does not snapshot. It stops at 034:
    // 035 later deletes the legacy-only Contact this test keeps.
    expect(applyMigrations(db, migrationsUpTo(34))).toEqual([33, 34]);

    const added = [
      'contact_cluster_state',
      'contact_decisions',
      'contact_id_redirects',
      'contact_identities',
      'contact_identity_kinds',
    ];
    expect(tables(db).filter((t) => added.includes(t))).toEqual(added);
    expect(rows(db, 'SELECT * FROM source_accounts')).toEqual(before.accounts);
    expect(rows(db, 'SELECT * FROM source_records')).toEqual(before.records);
    expect(
      rows(db, 'SELECT record_id,ordinal,role,kind,value,normalized_value FROM source_participant_identifiers'),
    ).toEqual(before.parties);
    expect(rows(db, 'SELECT * FROM source_checkpoints')).toEqual(before.checkpoints);
    // Derived state starts empty; the projection and the clustering pass fill it.
    for (const table of ['contact_identities', 'contact_decisions', 'contact_identity_kinds', 'contact_id_redirects'])
      expect(db.prepare(`SELECT count(*) n FROM ${table}`).get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT dirty,node_count,refused FROM contact_cluster_state').get()).toEqual({
      dirty: 1,
      node_count: 0,
      refused: 0,
    });
    // No Contact is invented, and the legacy one survives untouched.
    expect(rows(db, 'SELECT id,display_name FROM contacts')).toEqual([{ id: 'legacy', display_name: 'Legacy' }]);
    // The participant display name is captured from now on, not backfilled.
    expect(
      db
        .prepare(
          "SELECT display_name,identity_kind,identity_value FROM source_participant_identifiers WHERE record_id='rec'",
        )
        .get(),
    ).toEqual({ display_name: null, identity_kind: null, identity_value: null });
    expect(applyMigrations(db, migrationsUpTo(34))).toEqual([]);
  } finally {
    db.close();
  }
});

it('keeps a decision when its identity is gone, and refuses to delete a Contact an identity holds', () => {
  const db = new Database(':memory:');
  try {
    upTo(db, 33);
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('person','Ana',1,1)").run();
    db.prepare(
      `INSERT INTO contact_identities(identity_kind,identity_value,contact_id,first_seen_at,updated_at)
   VALUES('email','ana@example.com','person',1,1)`,
    ).run();
    db.prepare(
      `INSERT INTO contact_decisions VALUES('email','ana@example.com','phone','+15085551234','split',1)`,
    ).run();
    db.prepare("INSERT INTO contact_identity_kinds VALUES('email','ana@example.com','service',1)").run();

    expect(() => db.prepare("DELETE FROM contacts WHERE id='person'").run()).toThrow();
    db.prepare("DELETE FROM contact_identities WHERE identity_value='ana@example.com'").run();
    // The user's decisions are not derived state: they outlive the identity.
    expect(db.prepare('SELECT count(*) n FROM contact_decisions').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) n FROM contact_identity_kinds').get()).toEqual({ n: 1 });
  } finally {
    db.close();
  }
});

it('stores decision pairs in canonical order only', () => {
  const db = new Database(':memory:');
  try {
    upTo(db, 33);
    expect(() =>
      db.prepare("INSERT INTO contact_decisions VALUES('phone','+1','email','a@b','split',1)").run(),
    ).toThrow();
    db.prepare("INSERT INTO contact_decisions VALUES('email','a@b','phone','+1','split',1)").run();
    expect(db.prepare('SELECT count(*) n FROM contact_decisions').get()).toEqual({ n: 1 });
  } finally {
    db.close();
  }
});
