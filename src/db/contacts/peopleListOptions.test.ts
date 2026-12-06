/** restructure-people-three-tabs task 3.1: the People list options that the three tabs add. */
import { expect, it } from 'vitest';
import { open } from '../index';
import { setChatFavorite } from '../chat/chatLocalState';
import { seedRecord } from '../rag/testing';
import { insertCreatedContact, setContactAttention } from './contactProfiles';
import { listContactsPage } from './contacts';

type TestDb = ReturnType<typeof open>;
const known = (db: TestDb, name: string): string => insertCreatedContact(db, { name }, 1).contactId;
const unknown = (db: TestDb, id: string): void => {
  db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(
    id,
    `${id}@example.test`,
  );
};
/** Test-only: Contact `contactId` took part in one held gmail record at `at`. */
function interact(db: TestDb, contactId: string, at: number): void {
  const record = seedRecord(db, 'gmail', `opt-${contactId}`);
  const value = `${contactId}@example.test`;
  db.prepare(
    "INSERT OR IGNORE INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES('email',?,?,0)",
  ).run(value, contactId);
  db.prepare(
    `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_timestamp,
      source_context,self,resource,source_revision,connection_generation,identity_kind,identity_value)
     VALUES(?,0,'from','email',?,?,?,'personal',0,0,?,0,'email',?)`,
  ).run(record.id, value, value, at, record.revision, value);
}

it('explicit lists only Contacts with a personal choice at that level', () => {
  const db = open(':memory:');
  try {
    const never = known(db, 'Nora Never');
    const always = known(db, 'Alba Always');
    known(db, 'Ines Inherits');
    unknown(db, 'stranger');
    setContactAttention(db, never, 'never', 2);
    setContactAttention(db, always, 'always', 2);
    // Without `explicit`, Never also holds the Unknown sender, which inherits it.
    expect(listContactsPage(db, { limit: 50, filter: 'all', attention: 'never' }).items.map((c) => c.id)).toEqual(
      expect.arrayContaining([never, 'stranger']),
    );
    const chosen = listContactsPage(db, { limit: 50, filter: 'all', attention: 'never', explicit: true });
    expect(chosen.items.map((c) => c.id)).toEqual([never]);
    expect(chosen.total).toBe(1);
    expect(
      listContactsPage(db, { limit: 50, filter: 'all', attention: 'always', explicit: true }).items.map((c) => c.id),
    ).toEqual([always]);
    expect(listContactsPage(db, { limit: 50, filter: 'all', attention: 'priorities', explicit: true }).items).toEqual(
      [],
    );
  } finally {
    db.close();
  }
});

it('the favorites and unknown scopes list each matching Contact once', () => {
  const db = open(':memory:');
  try {
    const star = known(db, 'Stella Star');
    known(db, 'Otto Other');
    unknown(db, 'stranger');
    setChatFavorite(db, { kind: 'contact', contactId: star }, true, 2);
    expect(listContactsPage(db, { limit: 50, filter: 'all', group: 'favorites' }).items.map((c) => c.id)).toEqual([
      star,
    ]);
    // The Favorites scope is People Favorites: each row carries where the favorite comes from.
    expect(listContactsPage(db, { limit: 50, filter: 'all', group: 'favorites' }).items[0]).toMatchObject({
      favorite: true,
      favoriteOrigins: [{ kind: 'brief' }],
    });
    expect(listContactsPage(db, { limit: 50, filter: 'all' }).items[0]).not.toHaveProperty('favoriteOrigins');
    const strangers = listContactsPage(db, { limit: 50, filter: 'all', group: 'unknown' });
    expect(strangers.items.map((c) => c.id)).toEqual(['stranger']);
    expect(strangers.items[0]).toMatchObject({ status: 'unknown' });
  } finally {
    db.close();
  }
});

it('recent order sorts by the latest interaction, undated last, then name and id, across pages', () => {
  const db = open(':memory:');
  try {
    // Alphabetical order is the reverse of interaction order.
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      const id = known(db, `Person ${String(9 - i)}`);
      ids.push(id);
      if (i < 4) interact(db, id, 1_000 + i);
    }
    const first = listContactsPage(db, { limit: 4, order: 'recent', now: 10_000 });
    expect(first.items.map((c) => c.id)).toEqual([ids[3], ids[2], ids[1], ids[0]]);
    expect(first.total).toBe(6);
    const second = listContactsPage(db, { limit: 4, order: 'recent', now: 10_000, cursor: first.nextCursor! });
    // Undated: Person 4 (ids[5]) before Person 5 (ids[4]) by name.
    expect(second.items.map((c) => c.id)).toEqual([ids[5], ids[4]]);
    expect(second.nextCursor).toBeNull();
    // The default order stays A to Z.
    expect(listContactsPage(db, { limit: 50 }).items.map((c) => c.id)).toEqual([...ids].reverse());
  } finally {
    db.close();
  }
});

it('a cursor from one order or explicit scope is refused in another', () => {
  const db = open(':memory:');
  try {
    for (let i = 0; i < 3; i++) known(db, `Person ${i}`);
    const byName = listContactsPage(db, { limit: 1 });
    const recent = listContactsPage(db, { limit: 1, order: 'recent', now: 10_000 });
    expect(() => listContactsPage(db, { limit: 1, order: 'recent', now: 10_000, cursor: byName.nextCursor! })).toThrow(
      'invalid-contact-cursor',
    );
    expect(() => listContactsPage(db, { limit: 1, cursor: recent.nextCursor! })).toThrow('invalid-contact-cursor');
    expect(() => listContactsPage(db, { limit: 1, explicit: true, cursor: byName.nextCursor! })).toThrow(
      'invalid-contact-cursor',
    );
  } finally {
    db.close();
  }
});

it('a recent-order continuation survives a new interaction and is refused only when the listed set changes', () => {
  const db = open(':memory:');
  try {
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      ids.push(known(db, `Person ${i}`));
      interact(db, ids[i]!, 1_000 + i);
    }
    const first = listContactsPage(db, { limit: 2, order: 'recent', now: 10_000 });
    // A newer interaction reorders people; the continuation still answers.
    db.prepare('UPDATE source_participant_identifiers SET source_timestamp=5000 WHERE identity_value=?').run(
      `${ids[0]}@example.test`,
    );
    expect(() =>
      listContactsPage(db, { limit: 2, order: 'recent', now: 10_000, cursor: first.nextCursor! }),
    ).not.toThrow();
    // A Contact that joins the scope changes the set: the list must start again.
    known(db, 'Person New');
    expect(() => listContactsPage(db, { limit: 2, order: 'recent', now: 10_000, cursor: first.nextCursor! })).toThrow(
      'contacts-changed',
    );
  } finally {
    db.close();
  }
});
