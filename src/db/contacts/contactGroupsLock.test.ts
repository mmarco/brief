/**
 * Group membership writes read the group before they write (add-contact-management).
 * As a deferred transaction, a write another connection committed between that
 * read and the write made SQLite refuse the upgrade at once (SQLITE_BUSY;
 * busy_timeout cannot wait for it), and four processes share Brief's database.
 * Holding the write lock from the start makes the other writer wait instead.
 */
// Value: protects=adding or removing a group member never fails when a sync commits mid-edit; fails_when=the membership transaction is deferred again; why_new=the group tests run on one connection, so no commit can interleave; seam=none
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { open, type Db } from '../index';
import { createContact } from './contactShares';
import {
  createGroup,
  setDefaultLevels,
  setGroupLevel,
  moveGroup,
  effectiveLevelOf,
  effectiveLevelSql,
  identityLevel,
  addToGroup,
  removeFromGroup,
} from './contactGroups';

let dir: string;
let db: Db;
let contactId: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-group-lock-'));
  db = open(join(dir, 'brief.db'));
  contactId = createContact(db, { name: 'Ana Morgan' }, 1);
  // Inserted directly, so the group read below is first prepared inside the edit.
  db.prepare(
    "INSERT INTO contact_groups(id,name,name_key,rank,level,created_at,updated_at) VALUES('g1','Close family','close family',0,'forward',1,1)",
  ).run();
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** Runs `edit` with another connection committing right after the group is read. */
function interleaving(edit: () => void): boolean {
  const other = new Database(join(dir, 'brief.db'));
  other.pragma('busy_timeout = 0');
  const prepare = db.prepare.bind(db);
  let interleaved = false;
  (db as unknown as { prepare: typeof prepare }).prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (!sql.startsWith('SELECT id,name,rank,level FROM contact_groups WHERE id=?')) return statement;
    const get = statement.get.bind(statement);
    return Object.assign(Object.create(statement), {
      get: (...args: unknown[]) => {
        const row = get(...args);
        try {
          other.prepare('UPDATE contact_priority_defaults SET updated_at=updated_at+1 WHERE id=1').run();
          interleaved = true;
        } catch {
          /* waits for the lock: the fixed behaviour */
        }
        return row;
      },
    });
  }) as typeof prepare;
  try {
    expect(edit).not.toThrow();
  } finally {
    delete (db as unknown as { prepare?: unknown }).prepare;
    other.close();
  }
  return interleaved;
}

it('adds a member while another connection commits, holding the write lock from the start', () => {
  expect(interleaving(() => addToGroup(db, 'g1', contactId, 2))).toBe(false);
  expect(db.prepare('SELECT count(*) FROM contact_group_members WHERE group_id=?').pluck().get('g1')).toBe(1);
});

it('removes a member while another connection commits, holding the write lock from the start', () => {
  addToGroup(db, 'g1', contactId, 2);
  db.close();
  db = open(join(dir, 'brief.db'));
  expect(interleaving(() => removeFromGroup(db, 'g1', contactId))).toBe(false);
  expect(db.prepare('SELECT count(*) FROM contact_group_members WHERE group_id=?').pluck().get('g1')).toBe(0);
});

it('resolves the most attentive Group after reorder and keeps SQL/object defaults aligned', () => {
  const quiet = createGroup(db, 'Quiet', 2, 'quiet');
  addToGroup(db, quiet.id, contactId, 2);
  addToGroup(db, 'g1', contactId, 2);
  moveGroup(db, quiet.id, -1, 3);
  expect(effectiveLevelOf(db, [contactId]).get(contactId)!.level).toBe('forward');
  setGroupLevel(db, 'g1', 'usual', 4);
  setDefaultLevels(db, { everyone: 'quiet', favorites: 'usual' }, 4);
  expect(
    db
      .prepare(`SELECT ${effectiveLevelSql('c', "'person'", db)} FROM contacts c WHERE id=?`)
      .pluck()
      .get(contactId),
  ).toBe(effectiveLevelOf(db, [contactId]).get(contactId)!.level);
  expect(identityLevel(db, { kind: 'email', value: 'unknown@example.test' })).toBe('quiet');
});
