import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  open,
  ProfileTooNewError,
  readProfileVersion,
} from '../index';
import { openAt } from '../testing/openAt';

it('marks only user-created or user-named legacy profiles known while preserving local and source rows', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-recognition-migration-'));
  const path = join(dir, 'brief.db');
  let db = openAt(path, 70);
  try {
    db.prepare(
      `INSERT INTO contact_profiles(local_id,name,origin,created_at,updated_at,attention_override) VALUES
      ('created','Created','created',1,1,NULL),
      ('named','Named','edited',2,2,NULL),
      ('group-only',NULL,'edited',3,3,NULL),
      ('attention-only',NULL,'edited',4,4,'always')`,
    ).run();
    db.prepare("INSERT INTO contact_groups VALUES('g','Friends','friends',0,'quiet',1,1)").run();
    db.prepare("INSERT INTO contact_group_members(group_id,local_id,added_at) VALUES('g','group-only',5)").run();
    db.prepare(
      "UPDATE contact_priority_defaults SET everyone_level='forward',services_level='quiet',favorites_attention='priorities'",
    ).run();
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('a','gmail','a@example.com','Mail')",
    ).run();
    db.prepare(
      `INSERT INTO source_records(id,account_id,native_key,kind,revision,input_hash,normalization_version,payload_hash,state)
      VALUES('r','a','native','gmail',1,'input',1,'payload','live')`,
    ).run();
    const profiles = db
      .prepare('SELECT local_id,name,origin,attention_override FROM contact_profiles ORDER BY local_id')
      .all();
    const groups = db.prepare('SELECT * FROM contact_groups').all();
    const members = db.prepare('SELECT * FROM contact_group_members').all();
    const sources = db.prepare('SELECT * FROM source_records').all();

    expect(applyMigrations(db, MIGRATIONS)).toEqual([
      71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81, 82, 83, 84, 85, 86, 87, 88, 89, 90, 91, 92, 93, 94, 95, 96, 97, 98,
      99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119, 120, 121,
      122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132,
    ]);
    expect(db.prepare('SELECT local_id,known_by_user FROM contact_profiles ORDER BY local_id').all()).toEqual([
      { local_id: 'attention-only', known_by_user: 0 },
      { local_id: 'created', known_by_user: 1 },
      { local_id: 'group-only', known_by_user: 0 },
      { local_id: 'named', known_by_user: 1 },
    ]);
    expect(
      db.prepare('SELECT local_id,name,origin,attention_override FROM contact_profiles ORDER BY local_id').all(),
    ).toEqual(profiles);
    expect(
      db
        .prepare(
          'SELECT unknown_attention,everyone_level,services_level,favorites_attention FROM contact_priority_defaults WHERE id=1',
        )
        .get(),
    ).toEqual({
      unknown_attention: 'never',
      everyone_level: 'forward',
      services_level: 'quiet',
      favorites_attention: 'priorities',
    });
    expect(db.prepare('SELECT * FROM contact_groups').all()).toEqual(groups);
    expect(db.prepare('SELECT * FROM contact_group_members').all()).toEqual(members);
    expect(db.prepare('SELECT * FROM source_records').all()).toEqual(sources);
    expect(db.prepare('SELECT complete FROM contact_recognition_state WHERE id=1').pluck().get()).toBe(0);
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);

    db.close();
    expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
    db = open(path);
    db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,0)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
  } finally {
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('removes source-owned group facts with an account while retaining keyed local choices', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-imported-group-migration-'));
  const path = join(dir, 'brief.db');
  const db = openAt(path, 70);
  try {
    applyMigrations(db, MIGRATIONS);
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('contacts','google-contacts','user@example.com','Contacts')",
    ).run();
    db.prepare(
      `INSERT INTO contact_imported_groups
      (account_id,native_group_id,source,account_key,name,member_total,complete,generation,is_favorite)
      VALUES('contacts','friends','google-contacts','user@example.com','Friends',1,1,'run-1',0)`,
    ).run();
    db.prepare(
      `INSERT INTO contact_imported_group_members(account_id,native_group_id,native_contact_key)
      VALUES('contacts','friends','card-1')`,
    ).run();
    db.prepare(
      `INSERT INTO contact_imported_group_settings(source,account_key,native_group_id,attention,updated_at)
      VALUES('google-contacts','user@example.com','friends','always',10)`,
    ).run();
    db.prepare(
      `INSERT INTO attention_conversation_overrides
      (source,account_key,identity_kind,native_conversation_id,attention,updated_at)
      VALUES('gmail','user@example.com','native','thread-1','never',10)`,
    ).run();

    db.prepare("DELETE FROM source_accounts WHERE id='contacts'").run();
    expect(db.prepare('SELECT * FROM contact_imported_groups').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM contact_imported_group_members').all()).toEqual([]);
    expect(
      db.prepare('SELECT source,account_key,native_group_id,attention FROM contact_imported_group_settings').all(),
    ).toEqual([
      { source: 'google-contacts', account_key: 'user@example.com', native_group_id: 'friends', attention: 'always' },
    ]);
    expect(
      db
        .prepare(
          'SELECT source,account_key,identity_kind,native_conversation_id,attention FROM attention_conversation_overrides',
        )
        .all(),
    ).toEqual([
      {
        source: 'gmail',
        account_key: 'user@example.com',
        identity_kind: 'native',
        native_conversation_id: 'thread-1',
        attention: 'never',
      },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('advances the policy revision when an imported-group snapshot completes with no member-count change', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-imported-group-generation-'));
  const db = openAt(join(dir, 'brief.db'), 70);
  try {
    applyMigrations(db, MIGRATIONS);
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('contacts','google-contacts','user@example.com','Contacts')",
    ).run();
    const revision = db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get() as number;
    db.prepare(
      "INSERT INTO contact_imported_group_state(account_id,generation,complete,acquired_at) VALUES('contacts','run-1',0,1)",
    ).run();
    db.prepare(
      "UPDATE contact_imported_group_state SET generation='run-2',complete=1,acquired_at=2 WHERE account_id='contacts'",
    ).run();
    expect(db.prepare('SELECT revision FROM inbox_attention_policy WHERE id=1').pluck().get()).toBe(revision + 2);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('keeps an unavailable provider member count distinct from zero and rejects negative counts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-imported-group-count-'));
  const db = openAt(join(dir, 'brief.db'), 70);
  try {
    applyMigrations(db, MIGRATIONS);
    db.prepare(
      "INSERT INTO source_accounts(id,source,account_key,label) VALUES('contacts','google-contacts','user@example.com','Contacts')",
    ).run();
    const insert = db.prepare(`INSERT INTO contact_imported_groups
      (account_id,native_group_id,source,account_key,name,member_total,complete,generation,is_favorite)
      VALUES('contacts',?,'google-contacts','user@example.com','Friends',?,1,'run-1',0)`);
    insert.run('unavailable', null);
    insert.run('empty', 0);
    expect(
      db.prepare('SELECT native_group_id,member_total FROM contact_imported_groups ORDER BY native_group_id').all(),
    ).toEqual([
      { native_group_id: 'empty', member_total: 0 },
      { native_group_id: 'unavailable', member_total: null },
    ]);
    expect(() => insert.run('invalid', -1)).toThrow();
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
