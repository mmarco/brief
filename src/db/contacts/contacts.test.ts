import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { open as openDb, type Db } from '../index.js';
import { listContacts, getContact, listContactsPage } from './contacts.js';
import { contactKindSql } from './contactEntityKind.js';
import { updateContactProfile } from './contactProfiles.js';

function seedContact(
  db: Db,
  id: string,
  displayName: string,
  identifiers: Array<{ kind: string; value: string }> = [],
  avatarUri: string | null = null,
): void {
  const ts = Date.now();
  db.prepare(
    `INSERT INTO contacts (id, display_name, avatar_uri, metadata_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, displayName, avatarUri, null, ts, ts);
  for (const ident of identifiers) {
    db.prepare(
      `INSERT INTO contact_identities (identity_kind, identity_value, contact_id, first_seen_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(ident.kind, ident.value, id, ts, ts);
  }
}

describe('contacts queries', () => {
  let dataDir: string;
  let db: Db;

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), 'brief-contacts-test-'));
    db = openDb(join(dataDir, 'brief.db'));
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  test('listContacts returns empty array on empty DB', () => {
    expect(listContacts(db)).toEqual([]);
  });

  test('listContacts returns alphabetical order (case-insensitive)', () => {
    seedContact(db, 'c1', 'zara');
    seedContact(db, 'c2', 'Anna');
    seedContact(db, 'c3', 'maria');
    const names = listContacts(db).map((c) => c.displayName);
    expect(names).toEqual(['Anna', 'maria', 'zara']);
  });

  test('listContacts returns null lastInteractionAt and 0 count for contact with no content', () => {
    seedContact(db, 'lonely', 'Lonely Person');
    const [row] = listContacts(db);
    expect(row!.contentCount).toBe(0);
    expect(row!.lastInteractionAt).toBeNull();
  });

  test('getContact returns null for missing id', () => {
    expect(getContact(db, 'nonexistent')).toBeNull();
  });

  // Counts and last interaction come from source records:
  // contactConsolidatedReads.test.ts covers them.
  test('getContact returns the identities it holds', () => {
    seedContact(db, 'anna', 'Anna L.', [
      { kind: 'email', value: 'anna@x.com' },
      { kind: 'handle', value: '@anna' },
      { kind: 'card', value: 'card-record' },
    ]);

    const detail = getContact(db, 'anna');
    expect(detail).not.toBeNull();
    expect(detail!.identifiers).toHaveLength(2);
    expect(detail!.identifiers.map((i) => i.value).sort()).toEqual(['@anna', 'anna@x.com']);
    expect(detail!.contentCount).toBe(0);
    expect(detail!.lastInteractionAt).toBeNull();
  });

  test('listContactsPage walks the name-order index a page at a time (move-list-reads-off-main)', () => {
    const names = Array.from({ length: 130 }, (_v, i) => `${i % 2 ? 'a' : 'A'}${String(i).padStart(3, '0')}`);
    names.forEach((name, i) => {
      const id = `c${String(i).padStart(3, '0')}`;
      seedContact(db, id, name, [{ kind: 'email', value: `p${i}@example.com` }]);
      updateContactProfile(db, id, { name }, Date.now());
    });
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = listContactsPage(
        db,
        cursor ? { limit: 50, cursor, filter: 'people' } : { limit: 50, filter: 'people' },
      );
      expect(page.items.length).toBeLessThanOrEqual(50);
      // Counts come with the first page only (move-list-reads-off-main D6).
      if (!cursor) {
        expect(page.total).toBe(130);
        expect(page.counts).toEqual({ all: 130, people: 130, services: 0 });
      } else {
        expect(page).not.toHaveProperty('total');
        expect(page).not.toHaveProperty('counts');
        expect(listContactsPage(db, { limit: 50, cursor, filter: 'people', counts: true })).toMatchObject({
          total: 130,
          counts: { all: 130, people: 130, services: 0 },
        });
      }
      seen.push(...page.items.map((item) => item.displayName));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    const plan = (
      db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT c.id FROM contacts c WHERE ${contactKindSql()}='person'
      AND (c.display_name COLLATE NOCASE>? COLLATE NOCASE OR (c.display_name COLLATE NOCASE=? COLLATE NOCASE AND c.id>?))
      ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT ?`,
        )
        .all('a', 'a', '', 51) as { detail: string }[]
    )
      .map((row) => row.detail)
      .join(' | ');
    expect(plan).toMatch(/contacts_name_order/);
    expect(plan).not.toMatch(/TEMP B-TREE FOR ORDER BY/);
  });
});
