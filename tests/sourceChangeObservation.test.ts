import { afterEach, beforeEach, expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Evidence = { signatures: Record<string, string>; complete: boolean };
type ObservationHelpers = {
  sourceChangeEvidence(file: string, source: 'google-contacts' | 'gmail', accountId: string): Evidence;
  observationMatches(evidence: Evidence, baseline: Record<string, string>, phase: 'changed' | 'restored'): boolean;
};

let dir: string;
let file: string;
let db: Database.Database;
// Load the E2E helper before timed fixture setup. Keep its path dynamic across the TypeScript project boundary.
const observationModule = '../e2e/helpers/sourceChangeObservation';
const helpers = (await import(observationModule)) as unknown as ObservationHelpers;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-source-observation-'));
  file = join(dir, 'brief.db');
  db = new Database(file);
  db.exec(`
    CREATE TABLE source_accounts(id TEXT PRIMARY KEY,source TEXT NOT NULL);
    CREATE TABLE source_connections(account_id TEXT PRIMARY KEY,enabled INTEGER NOT NULL,phase TEXT NOT NULL,generation INTEGER NOT NULL);
    CREATE TABLE contact_imported_group_state(account_id TEXT PRIMARY KEY,generation TEXT NOT NULL,complete INTEGER NOT NULL,acquired_at INTEGER NOT NULL);
    CREATE TABLE contact_imported_groups(account_id TEXT NOT NULL,native_group_id TEXT NOT NULL,is_favorite INTEGER NOT NULL,complete INTEGER NOT NULL,PRIMARY KEY(account_id,native_group_id));
    CREATE TABLE contact_imported_group_members(account_id TEXT NOT NULL,native_group_id TEXT NOT NULL,native_contact_key TEXT NOT NULL);
    CREATE TABLE gmail_mute_state(account_id TEXT PRIMARY KEY,generation TEXT NOT NULL,acquired_at INTEGER NOT NULL);
    CREATE TABLE gmail_muted_threads(account_id TEXT NOT NULL,native_thread_id TEXT NOT NULL);
    INSERT INTO source_accounts VALUES('contacts','google-contacts'),('mail','gmail');
    INSERT INTO source_connections VALUES('contacts',1,'idle',7),('mail',1,'idle',9);
    INSERT INTO contact_imported_group_state VALUES('contacts','7',1,100);
    INSERT INTO gmail_mute_state VALUES('mail','9',100);
    INSERT INTO contact_imported_groups VALUES('contacts','user-group',0,1),('contacts','favorite-group',1,1);
  `);
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('changed Contacts memberships and favorites require complete coverage for the current generation', () => {
  const baseline = helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts').signatures;
  db.exec(
    "INSERT INTO contact_imported_group_members VALUES('contacts','user-group','card-1'),('contacts','favorite-group','card-1')",
  );
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(true);

  db.exec("UPDATE contact_imported_group_state SET complete=0 WHERE account_id='contacts'");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(false);
  db.exec("UPDATE contact_imported_group_state SET complete=1,generation='6' WHERE account_id='contacts'");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(false);
});

test('Contacts restoration waits for both ordinary memberships and favorites', () => {
  const baseline = helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts').signatures;
  db.exec("INSERT INTO contact_imported_group_members VALUES('contacts','favorite-group','card-1')");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(false);
  db.exec("INSERT INTO contact_imported_group_members VALUES('contacts','user-group','card-1')");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(true);

  db.exec("DELETE FROM contact_imported_group_members WHERE native_group_id='user-group'");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'restored'),
  ).toBe(false);
  db.exec("DELETE FROM contact_imported_group_members WHERE native_group_id='favorite-group'");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'restored'),
  ).toBe(true);
});

test('Contacts evidence rejects incomplete membership for either held group', () => {
  const baseline = helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts').signatures;
  db.exec(
    "INSERT INTO contact_imported_group_members VALUES('contacts','user-group','card-1'),('contacts','favorite-group','card-1')",
  );
  db.exec("UPDATE contact_imported_groups SET complete=0 WHERE native_group_id='user-group'");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(false);
  db.exec("UPDATE contact_imported_groups SET complete=1 WHERE native_group_id='user-group'");
  db.exec("UPDATE contact_imported_groups SET complete=0 WHERE native_group_id='favorite-group'");
  expect(
    helpers.observationMatches(helpers.sourceChangeEvidence(file, 'google-contacts', 'contacts'), baseline, 'changed'),
  ).toBe(false);
});

test('Gmail mute hash transition requires a current complete mute walk', () => {
  const baseline = helpers.sourceChangeEvidence(file, 'gmail', 'mail').signatures;
  db.exec("INSERT INTO gmail_muted_threads VALUES('mail','thread-1')");
  expect(helpers.observationMatches(helpers.sourceChangeEvidence(file, 'gmail', 'mail'), baseline, 'changed')).toBe(
    true,
  );
  db.exec("DELETE FROM gmail_mute_state WHERE account_id='mail'");
  expect(helpers.observationMatches(helpers.sourceChangeEvidence(file, 'gmail', 'mail'), baseline, 'changed')).toBe(
    false,
  );
  db.exec("INSERT INTO gmail_mute_state VALUES('mail','8',100)");
  expect(helpers.observationMatches(helpers.sourceChangeEvidence(file, 'gmail', 'mail'), baseline, 'changed')).toBe(
    false,
  );
});

test('changed evidence with a missing baseline key cannot pass through an unrelated hash', () => {
  expect(
    helpers.observationMatches(
      { complete: true, signatures: { favorites: 'changed', unrelated: 'changed' } },
      { favorites: 'original', memberships: 'original' },
      'changed',
    ),
  ).toBe(false);
});
