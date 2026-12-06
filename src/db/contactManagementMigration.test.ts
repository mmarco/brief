/**
 * Migration 066 (add-contact-management): the user's Contact details, groups
 * and shares, and the identity-holder table, without touching a source record
 * or losing a derived row.
 */
import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applyMigrations,
  LATEST_SCHEMA_VERSION,
  MIGRATIONS,
  open,
  ProfileTooNewError,
  readProfileVersion,
} from './index';
import { openAt } from './testing/openAt';
import type { Db } from './index';
import { ensureSourceAccount } from './source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from './source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './source/sourceRetrieval';
import { fixturePayload } from '../index/testing/sourceFixture';
import { normalizeContent } from '../shared/node/contentNormalization';
import { enqueueProjection } from './source/sourceProjection';
import { stepContactProjection } from './contacts/contactProjection';
import { resolveContactId } from './contacts/contactClustering';
import type { SourcePayload } from '../source/contract';

it('carries every identity, decision and search key, backfills one holder each and seeds the defaults', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contact-mgmt-')),
    path = join(dir, 'brief.db');
  let db = openAt(path, 65);
  try {
    db.prepare(
      "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('c1','Ana',1,1),('c2','Pedro',2,2)",
    ).run();
    db.prepare(
      `INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,name_key,attached_rule,
   attached_to_kind,attached_to_value,first_seen_at,updated_at,search_key) VALUES
   ('email','ana@example.com','c1','Ana Morgan','record','ana morgan','root',NULL,NULL,1,1,'ana morgan ana@example.com'),
   ('phone','+14155550100','c1',NULL,'none',NULL,'shared-phone','email','ana@example.com',1,1,NULL),
   ('email','pedro@example.com','c2','Pedro','record',NULL,'root',NULL,NULL,2,2,'pedro')`,
    ).run();
    db.prepare(
      "INSERT INTO contact_decisions VALUES('email','ana@example.com','email','pedro@example.com','split',5)",
    ).run();
    const identities = db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all();
    const sources = db.prepare('SELECT * FROM source_records').all();

    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 66),
      ),
    ).toEqual([66]);
    expect(db.prepare('SELECT * FROM contact_identities ORDER BY identity_kind,identity_value').all()).toEqual(
      identities,
    );
    expect(db.prepare('SELECT a_kind,a_value,b_kind,b_value,decision FROM contact_decisions').all()).toEqual([
      { a_kind: 'email', a_value: 'ana@example.com', b_kind: 'email', b_value: 'pedro@example.com', decision: 'split' },
    ]);
    expect(
      db
        .prepare(
          'SELECT identity_kind,identity_value,contact_id,shared FROM contact_identity_holders ORDER BY identity_kind,identity_value',
        )
        .all(),
    ).toEqual([
      { identity_kind: 'email', identity_value: 'ana@example.com', contact_id: 'c1', shared: 0 },
      { identity_kind: 'email', identity_value: 'pedro@example.com', contact_id: 'c2', shared: 0 },
      { identity_kind: 'phone', identity_value: '+14155550100', contact_id: 'c1', shared: 0 },
    ]);
    expect(db.prepare('SELECT everyone_level,services_level FROM contact_priority_defaults').get()).toEqual({
      everyone_level: 'usual',
      services_level: 'quiet',
    });
    expect(db.prepare('SELECT dirty FROM contact_cluster_state').pluck().get()).toBe(1);
    expect(db.prepare('SELECT * FROM source_records').all()).toEqual(sources);
    expect(db.pragma('foreign_key_check')).toEqual([]);

    // The triggers keep an ordinary identity's holder in step with its primary column.
    db.prepare("UPDATE contact_identities SET contact_id='c2' WHERE identity_kind='phone'").run();
    expect(
      db.prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='phone'").pluck().all(),
    ).toEqual(['c2']);
    db.prepare("DELETE FROM contact_identities WHERE identity_kind='phone'").run();
    expect(db.prepare("SELECT count(*) FROM contact_identity_holders WHERE identity_kind='phone'").pluck().get()).toBe(
      0,
    );
    // A Brief-local identity and a decision naming it are now admitted.
    db.prepare(
      "INSERT INTO contact_identities(identity_kind,identity_value,contact_id,display_name,name_source,first_seen_at,updated_at) VALUES('local','u1','c1','Ana','user',3,3)",
    ).run();
    db.prepare("INSERT INTO contact_decisions VALUES('email','ana@example.com','local','u1','merge',6)").run();

    db.close();
    db = open(path);
    expect(applyMigrations(db, MIGRATIONS)).toEqual([]);
    expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('a profile newer than this build is refused before any write, as 066 is for a 065 build', () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contact-mgmt-too-new-')),
    path = join(dir, 'brief.db');
  try {
    const db = open(path);
    // A 065 build compares the profile's recorded version (66) with its own (65) and refuses.
    expect(readProfileVersion(path)).toBe(LATEST_SCHEMA_VERSION);
    db.prepare('INSERT INTO schema_migrations VALUES(?,0)').run(LATEST_SCHEMA_VERSION + 1);
    db.close();
    expect(() => open(path)).toThrow(ProfileTooNewError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function card(
  nativeKey: string,
  name: string,
  identifiers: Array<{ kind: 'email' | 'phone'; value: string }>,
): SourcePayload {
  const payload = fixturePayload(nativeKey, 'apple-contacts');
  if (payload.source !== 'apple-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = identifiers.map((i) => ({
    kind: i.kind,
    label: 'home',
    value: i.value,
    normalizedValue: i.value,
  }));
  return payload;
}
function insert(db: Db, payload: SourcePayload): SourceRecord {
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `${payload.source}:${payload.nativeKey}`,
    account_id: account.id,
    native_key: payload.nativeKey,
    kind: payload.source,
    revision: 1,
    input_hash: '',
    payload_hash: '',
    normalization_version: 1,
    state: 'live',
  };
  db.transaction(() => {
    putSourceRecord(db, record);
    RETRIEVAL_REPOSITORIES[payload.source].write(db, record, { payload, normalized: normalizeContent(payload) });
    enqueueProjection(db, record, 0);
  })();
  return record;
}
async function drain(db: Db): Promise<void> {
  for (let i = 0; i < 20; i++) await stepContactProjection(db, 'US');
}
/** What a 065 build's clustering left: the card and its phone moved into `keep`, the card's own Contact retired with a redirect. */
function asOldBuildMerged(db: Db, keep: string, [cardId, phone]: [string, string]): void {
  const lost = (
    db
      .prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='card' AND identity_value=?")
      .get(cardId) as { contact_id: string }
  ).contact_id;
  db.prepare(
    "UPDATE contact_identities SET contact_id=? WHERE (identity_kind='card' AND identity_value=?) OR (identity_kind='phone' AND identity_value=?)",
  ).run(keep, cardId, phone);
  db.prepare('UPDATE contact_source_cards SET contact_id=? WHERE record_id=?').run(keep, cardId);
  if (lost !== keep) {
    db.prepare('INSERT INTO contact_id_redirects VALUES(?,?,1)').run(lost, keep);
    db.prepare(
      'DELETE FROM contacts WHERE id=? AND NOT EXISTS(SELECT 1 FROM contact_identities WHERE contact_id=?)',
    ).run(lost, lost);
  }
}
const contactOf = (db: Db, id: string): string =>
  (
    db.prepare("SELECT contact_id FROM contact_identities WHERE identity_kind='card' AND identity_value=?").get(id) as {
      contact_id: string;
    }
  ).contact_id;

it('splits a household a phone alone had merged, keeping the id with the larger part, and keeps a merge the user made', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contact-mgmt-household-')),
    path = join(dir, 'brief.db');
  let db = openAt(path, 65);
  try {
    await stepContactProjection(db, 'US');
    const helena = insert(
      db,
      card('helena', 'Helena Morgan', [
        { kind: 'phone', value: '+14155550100' },
        { kind: 'email', value: 'helena@example.test' },
      ]),
    );
    const joao = insert(db, card('joao', 'João Morgan', [{ kind: 'phone', value: '+14155550100' }]));
    const dan = insert(db, card('dan', 'Daniel Ortiz', [{ kind: 'phone', value: '+14155550199' }]));
    const lena = insert(db, card('lena', 'Lena Park', [{ kind: 'phone', value: '+14155550199' }]));
    await drain(db);
    // Before: a 065 build had merged each pair through its phone. This build's
    // clustering no longer would, so write the state that build left behind.
    const household = contactOf(db, helena.id),
      office = contactOf(db, dan.id);
    asOldBuildMerged(db, household, [joao.id, '+14155550100']);
    asOldBuildMerged(db, office, [lena.id, '+14155550199']);
    expect(contactOf(db, joao.id)).toBe(household);
    expect(contactOf(db, lena.id)).toBe(office);
    // The user had merged the office pair on purpose.
    db.prepare("INSERT INTO contact_decisions VALUES('card',?,'card',?,'merge',1)").run(...[dan.id, lena.id].sort());
    const sources = db.prepare('SELECT * FROM source_records ORDER BY id').all();

    expect(
      applyMigrations(
        db,
        MIGRATIONS.filter((m) => m.version <= 66),
      ),
    ).toEqual([66]);
    db.close();
    db = open(path);
    await drain(db);
    // Helena's side holds more identities (her card, the phone, her email): it keeps the id.
    expect(contactOf(db, helena.id)).toBe(household);
    expect(contactOf(db, joao.id)).not.toBe(household);
    expect(
      db.prepare("SELECT count(*) FROM contact_identity_holders WHERE identity_value='+14155550100'").pluck().get(),
    ).toBe(2);
    // A link to the old id still opens a Contact.
    expect(resolveContactId(db, household)).toBe(household);
    // The user's merge holds.
    expect(contactOf(db, lena.id)).toBe(contactOf(db, dan.id));
    expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(sources);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
