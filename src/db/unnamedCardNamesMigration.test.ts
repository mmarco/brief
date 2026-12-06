/**
 * Migration 052 (fix-unnamed-card-merge) on owned temporary profiles: the
 * "(unnamed card)" names an older projection stored are cleared, and the next
 * clustering pass takes the Contact they merged apart.
 */
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, open, type Db } from './index';
import { openAt } from './testing/openAt';
import { ensureSourceAccount } from './source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from './source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from './source/sourceRetrieval';
import { enqueueProjection, projectionStatus } from './source/sourceProjection';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contacts/contactProjection';
import { runContactClustering } from './contacts/contactClustering';
import { fixturePayload } from '../index/testing/sourceFixture';
import { normalizeContent } from '../shared/node/contentNormalization';
import type { SourcePayload } from '../source/contract';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const profile = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-052-'));
  dirs.push(dir);
  return join(dir, 'brief.db');
};

function insertCard(db: Db, nativeKey: string, name: string, email: string): SourceRecord {
  const payload: SourcePayload = fixturePayload(nativeKey, 'google-contacts');
  if (payload.source !== 'google-contacts') throw Error('fixture');
  payload.displayName = name;
  payload.identifiers = [{ kind: 'email', label: 'work', value: email, normalizedValue: email }];
  const account = ensureSourceAccount(db, payload.source, payload.source);
  const record: SourceRecord = {
    id: `google-contacts:${payload.nativeKey}`,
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
  for (let i = 0; i < 30; i++) {
    await stepContactProjection(db, 'US');
    if (projectionStatus(db, CONTACT_TARGET) === 'current' && contactProjectionStatus(db).pending === 0) return;
  }
  throw Error('contact projection did not settle');
}
const contactOf = (db: Db, kind: string, value: string): string =>
  (
    db
      .prepare('SELECT contact_id FROM contact_identities WHERE identity_kind=? AND identity_value=?')
      .get(kind, value) as { contact_id: string }
  ).contact_id;

it('clears the stored "(unnamed card)" names and lets the next pass split what they merged', async () => {
  const path = profile();
  const old = openAt(path, 51);
  await stepContactProjection(old, 'US');
  const ana = insertCard(old, 'ana', 'Ana Costa', 'ana@work.test');
  const first = insertCard(old, 'n1', '', 'ana@work.test');
  const second = insertCard(old, 'n2', '', 'lead@vendor.test');
  const bob = insertCard(old, 'bob', 'Bob Other', 'bob@other.test');
  await drain(old);
  // What the older projection stored: the placeholder as each nameless card's
  // name, on the card and on the address only it names.
  old
    .prepare(
      `UPDATE contact_identities SET display_name='(unnamed card)',name_source='card',name_key='unnamed card'
    WHERE (identity_kind='card' AND identity_value IN (?,?)) OR identity_value='lead@vendor.test'`,
    )
    .run(first.id, second.id);
  // Recreate the pre-052 cluster rather than asking today's clustering recipe
  // to merge by this placeholder: current rules correctly refuse that merge.
  const merged = contactOf(old, 'card', ana.id);
  const retired = contactOf(old, 'card', second.id);
  old
    .prepare(
      "UPDATE contact_identities SET contact_id=? WHERE (identity_kind='card' AND identity_value=?) OR (identity_kind='email' AND identity_value='lead@vendor.test')",
    )
    .run(merged, second.id);
  old.prepare('UPDATE contact_source_cards SET contact_id=? WHERE record_id=?').run(merged, second.id);
  old.prepare('INSERT INTO contact_id_redirects VALUES(?,?,1)').run(retired, merged);
  old.prepare('DELETE FROM contacts WHERE id=?').run(retired);
  old.prepare('UPDATE contact_cluster_state SET dirty=0 WHERE id=1').run();
  expect(contactOf(old, 'card', second.id)).toBe(merged);
  // Redirects the merge left into the merged Contact, and one into an unrelated Contact.
  const bobContact = contactOf(old, 'card', bob.id);
  old
    .prepare('INSERT INTO contact_id_redirects VALUES (?,?,1),(?,?,1)')
    .run('retired-into-merged', merged, 'retired-into-bob', bobContact);
  expect(old.prepare('SELECT count(*) n FROM contact_id_redirects WHERE contact_id=?').get(merged)).not.toEqual({
    n: 0,
  });
  const named = old
    .prepare(
      `SELECT identity_kind,identity_value,display_name,name_source,name_key FROM contact_identities
    WHERE display_name<>'(unnamed card)' ORDER BY identity_kind,identity_value`,
    )
    .all();
  old.close();

  const db = open(path);
  try {
    expect(db.prepare('SELECT count(*) n FROM schema_migrations WHERE version=52').get()).toEqual({ n: 1 });
    expect(
      db
        .prepare(
          `SELECT identity_kind,identity_value,display_name,name_source,name_key FROM contact_identities
      WHERE identity_value IN (?,?,'lead@vendor.test') ORDER BY identity_kind,identity_value`,
        )
        .all(first.id, second.id),
    ).toEqual([
      { identity_kind: 'card', identity_value: first.id, display_name: null, name_source: 'none', name_key: null },
      { identity_kind: 'card', identity_value: second.id, display_name: null, name_source: 'none', name_key: null },
      {
        identity_kind: 'email',
        identity_value: 'lead@vendor.test',
        display_name: null,
        name_source: 'none',
        name_key: null,
      },
    ]);
    // Real names are untouched.
    expect(
      db
        .prepare(
          `SELECT identity_kind,identity_value,display_name,name_source,name_key FROM contact_identities
      WHERE display_name IS NOT NULL ORDER BY identity_kind,identity_value`,
        )
        .all(),
    ).toEqual(named);
    expect(db.prepare('SELECT dirty FROM contact_cluster_state WHERE id=1').get()).toEqual({ dirty: 1 });
    // An old id no longer forwards to whichever part keeps the merged id; others still forward.
    expect(db.prepare('SELECT count(*) n FROM contact_id_redirects WHERE contact_id=?').get(merged)).toEqual({ n: 0 });
    expect(
      db.prepare("SELECT contact_id FROM contact_id_redirects WHERE old_contact_id='retired-into-bob'").get(),
    ).toEqual({ contact_id: bobContact });
    expect(db.pragma('foreign_key_check')).toEqual([]);

    runContactClustering(db, 20);
    expect(contactOf(db, 'card', first.id)).toBe(contactOf(db, 'card', ana.id));
    expect(contactOf(db, 'card', second.id)).not.toBe(contactOf(db, 'card', ana.id));
    expect(db.prepare('SELECT display_name FROM contacts WHERE id=?').get(contactOf(db, 'card', ana.id))).toEqual({
      display_name: 'Ana Costa',
    });

    // A later pass over the same cards stores no placeholder again.
    await stepContactProjection(db, 'US');
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM contact_identities WHERE display_name='(unnamed card)' OR name_key='unnamed card'",
        )
        .get(),
    ).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('is registered additive and with foreign keys on', () => {
  const migration = MIGRATIONS.find((m) => m.version === 52);
  expect(migration).toMatchObject({ version: 52, name: '052_unnamed_card_names' });
  expect(migration).not.toHaveProperty('foreignKeysOff');
  expect(migration).not.toHaveProperty('precheck');
});
