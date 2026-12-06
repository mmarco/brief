/**
 * A detail written to a Contact must land on the Contact it means even when
 * the backfill worker merges that Contact into another meanwhile: the write
 * resolves the Contact under its own write lock, so it never resolves one
 * Contact and writes to another (add-contact-management).
 */
// Value: protects=a relationship set while a regroup merges the Contact is kept on the merged person; fails_when=the Contact is resolved before the write lock and the write lands on a Contact that no longer holds its details; why_new=every profile test runs on one connection, so no merge can commit mid-write; seam=none
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../index';
import { seedRecord } from '../rag/testing';
import { CONTACT_TARGET, contactProjectionStatus, stepContactProjection } from './contactProjection';
import { projectionStatus } from '../source/sourceProjection';
import { resolveContactId } from './contactClustering';
import { profileOfContact, updateContactProfile, setContactAttention } from './contactProfiles';

let dir: string;
let db: Db;
let home: string;
let work: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brief-profile-race-'));
  db = open(join(dir, 'brief.db'));
  await stepContactProjection(db, 'US');
  for (const [key, sender] of [
    ['m1', 'ana@home.test'],
    ['m2', 'ana@work.test'],
  ] as const)
    seedRecord(db, 'gmail', key, {
      edit: (p) => {
        if (p.source === 'gmail') p.participants = [{ role: 'sender', kind: 'email', value: sender }];
      },
    });
  for (
    let i = 0;
    i < 30 && (projectionStatus(db, CONTACT_TARGET) !== 'current' || contactProjectionStatus(db).pending > 0);
    i++
  )
    await stepContactProjection(db, 'US');
  const of = (value: string): string =>
    db.prepare('SELECT contact_id FROM contact_identities WHERE identity_value=?').pluck().get(value) as string;
  home = of('ana@home.test');
  work = of('ana@work.test');
  db.close();
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

it.each(['relationship', 'attention'] as const)('sets %s on the Contact under its write lock', (field) => {
  const other = new Database(join(dir, 'brief.db'));
  other.pragma('busy_timeout = 0');
  const prepare = db.prepare.bind(db);
  let merged = false;
  (db as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!sql.startsWith('SELECT contact_id FROM contact_id_redirects WHERE old_contact_id=?')) return statement;
    const get = statement.get.bind(statement);
    return Object.assign(Object.create(statement), {
      get: (...args: unknown[]) => {
        const row = get(...args);
        // The backfill worker merges the home Contact into the work one right after it was looked up.
        if (!merged) {
          try {
            other
              .transaction(() => {
                other.prepare('UPDATE contact_identities SET contact_id=? WHERE contact_id=?').run(work, home);
                other.prepare('INSERT INTO contact_id_redirects VALUES(?,?,?)').run(home, work, 2);
                other.prepare('DELETE FROM contacts WHERE id=?').run(home);
              })
              .immediate();
            merged = true;
          } catch {
            /* waits for the write lock: the fixed behaviour */
          }
        }
        return row;
      },
    });
  }) as typeof prepare;
  try {
    if (field === 'relationship') updateContactProfile(db, home, { relationship: 'Partner' }, 3);
    else setContactAttention(db, home, 'never', 3);
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
    other.close();
  }
  expect(merged).toBe(false);
  expect(profileOfContact(db, resolveContactId(db, home))).toMatchObject(
    field === 'relationship' ? { relationship: 'Partner' } : { attention_override: 'never' },
  );
});
