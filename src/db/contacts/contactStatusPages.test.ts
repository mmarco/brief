import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../index';
import { insertCreatedContact } from './contactProfiles';
import { getContact, listContactsPage } from './contacts';

let db: Db;
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-contact-status-'));
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('Known/Unknown is a server-side scope with bounded pages and matching counts', () => {
  for (let n = 0; n < 57; n++)
    db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(
      `unknown-${n}`,
      `A${String(n).padStart(2, '0')}@example.test`,
    );
  const known = insertCreatedContact(db, { name: 'Zoe Approved' }, 2).contactId;
  const first = listContactsPage(db, { limit: 50, filter: 'all', status: 'unknown' });
  expect(first.items).toHaveLength(50);
  expect(first.total).toBe(57);
  expect(first.statusCounts).toEqual({ all: 58, known: 1, unknown: 57 });
  expect(first.items.every((row) => row.status === 'unknown' && row.nameKnown === false)).toBe(true);
  expect(first.nextCursor).toBeTruthy();
  const last = listContactsPage(db, { limit: 50, filter: 'all', status: 'unknown', cursor: first.nextCursor! });
  expect(last.items).toHaveLength(7);
  expect(new Set([...first.items, ...last.items].map((row) => row.id)).size).toBe(57);
  const approved = listContactsPage(db, { limit: 50, filter: 'all', status: 'known' });
  expect(approved.items.map((row) => row.id)).toEqual([known]);
  expect(approved.total).toBe(1);
  expect(approved.statusCounts).toEqual({ all: 58, known: 1, unknown: 57 });
  expect(approved.items[0]).toMatchObject({ status: 'known', nameKnown: true });
  expect(getContact(db, known)).toMatchObject({ status: 'known', nameKnown: true, recognition: { incomplete: true } });
});

test('a status-scoped cursor cannot be replayed in another status scope', () => {
  for (let n = 0; n < 2; n++)
    db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(
      `u${n}`,
      `Unknown ${n}`,
    );
  const first = listContactsPage(db, { limit: 1, filter: 'all', status: 'unknown' });
  expect(() => listContactsPage(db, { limit: 1, filter: 'all', status: 'known', cursor: first.nextCursor! })).toThrow(
    'invalid-contact-cursor',
  );
});
