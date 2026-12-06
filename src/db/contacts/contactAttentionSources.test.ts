/** restructure-people-three-tabs task 3.2: the source chain behind one Contact's level, and the board column totals. */
import { expect, it } from 'vitest';
import { open } from '../index';
import { setChatFavorite } from '../chat/chatLocalState';
import { setContactKind } from './contactEntityKind';
import { addToGroup, attentionGroups, contactAttentionOf, contactAttentionSources, createGroup } from './contactGroups';
import { insertCreatedContact, setContactAttention } from './contactProfiles';
import { createContact } from './contactShares';

type TestDb = ReturnType<typeof open>;
const known = (db: TestDb, name: string): string => insertCreatedContact(db, { name }, 1).contactId;
const unknown = (db: TestDb, id: string): string => {
  db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(
    id,
    `${id}@example.test`,
  );
  return id;
};
const kinds = (db: TestDb, id: string) =>
  contactAttentionSources(db, id)!.rows.map((row) => [
    row.source.kind === 'group' ? row.source.name : row.source.kind,
    row.level,
    row.decides,
  ]);

it('a personal choice decides over Favorites and a Group, and reset gives Favorites', () => {
  const db = open(':memory:');
  try {
    const jonas = known(db, 'Jonas Berg');
    setChatFavorite(db, { kind: 'contact', contactId: jonas }, true, 2);
    addToGroup(db, createGroup(db, 'Design team', 2, 'forward').id, jonas, 2);
    setContactAttention(db, jonas, 'priorities', 3);
    expect(contactAttentionSources(db, jonas)).toMatchObject({
      contactId: jonas,
      level: 'priorities',
      afterReset: 'always',
      rule: 'personal',
    });
    expect(kinds(db, jonas)).toEqual([
      ['personal', 'priorities', true],
      ['favorites', 'always', false],
      ['Design team', 'always', false],
    ]);
  } finally {
    db.close();
  }
});

it('Favorites decide over a Group', () => {
  const db = open(':memory:');
  try {
    const ana = known(db, 'Ana Lima');
    setChatFavorite(db, { kind: 'contact', contactId: ana }, true, 2);
    addToGroup(db, createGroup(db, 'Vendors', 2, 'quiet').id, ana, 2);
    expect(contactAttentionSources(db, ana)).toMatchObject({
      level: 'always',
      afterReset: 'always',
      rule: 'favorites',
    });
    expect(kinds(db, ana)).toEqual([
      ['favorites', 'always', true],
      ['Vendors', 'never', false],
    ]);
  } finally {
    db.close();
  }
});

it('with two Groups the most attentive Group decides', () => {
  const db = open(':memory:');
  try {
    const sam = known(db, 'Sam Okafor');
    addToGroup(db, createGroup(db, 'Book club', 2, 'usual').id, sam, 2);
    addToGroup(db, createGroup(db, 'Family', 2, 'forward').id, sam, 2);
    expect(contactAttentionSources(db, sam)).toMatchObject({ level: 'always', rule: 'group' });
    expect(kinds(db, sam)).toEqual([
      ['Family', 'always', true],
      ['Book club', 'priorities', false],
    ]);
  } finally {
    db.close();
  }
});

it('an Unknown Contact follows the Unknown default, which decides before Favorites', () => {
  const db = open(':memory:');
  try {
    const stranger = unknown(db, 'stranger');
    expect(contactAttentionSources(db, stranger)).toMatchObject({ level: 'never', afterReset: 'never', rule: null });
    expect(kinds(db, stranger)).toEqual([['unknown', 'never', true]]);
    setChatFavorite(db, { kind: 'contact', contactId: stranger }, true, 2);
    expect(contactAttentionSources(db, stranger)).toMatchObject({ level: 'never', rule: 'unknown' });
    expect(kinds(db, stranger)).toEqual([
      ['unknown', 'never', true],
      ['favorites', 'always', false],
    ]);
  } finally {
    db.close();
  }
});

it('a Contact in no set shows one row: Everyone else for a person, Services for a service', () => {
  const db = open(':memory:');
  try {
    const olivia = known(db, 'Olivia Park');
    expect(contactAttentionSources(db, olivia)).toMatchObject({ level: 'priorities', rule: null });
    expect(kinds(db, olivia)).toEqual([['everyone', 'priorities', true]]);
    const bot = createContact(
      db,
      { name: 'Billing Bot', identities: [{ kind: 'email', value: 'billing@example.test', placement: 'move' }] },
      1,
    );
    setContactKind(db, bot, 'service', 2);
    expect(kinds(db, bot)).toEqual([['services', 'never', true]]);
    // A personal choice keeps the fallback row so the reset result is visible.
    setContactAttention(db, olivia, 'never', 3);
    expect(contactAttentionSources(db, olivia)).toMatchObject({
      level: 'never',
      afterReset: 'priorities',
      rule: 'personal',
    });
    expect(kinds(db, olivia)).toEqual([
      ['personal', 'never', true],
      ['everyone', 'priorities', false],
    ]);
  } finally {
    db.close();
  }
});

it('answers null for a Contact that does not exist', () => {
  const db = open(':memory:');
  try {
    expect(contactAttentionSources(db, 'missing')).toBeNull();
  } finally {
    db.close();
  }
});

it('agrees with contactAttentionOf for every Contact, and the column totals count effective levels', () => {
  const db = open(':memory:');
  try {
    const family = createGroup(db, 'Family', 2, 'forward').id;
    const vendors = createGroup(db, 'Vendors', 2, 'quiet').id;
    const ids: string[] = [];
    for (let i = 0; i < 50; i++) {
      const id = i % 7 === 0 ? unknown(db, `stranger-${i}`) : known(db, `Person ${String(i).padStart(2, '0')}`);
      ids.push(id);
      if (i % 7 === 0) continue;
      if (i % 3 === 0) addToGroup(db, family, id, 2);
      if (i % 4 === 0) addToGroup(db, vendors, id, 2);
      if (i % 5 === 0) setChatFavorite(db, { kind: 'contact', contactId: id }, true, 2);
      if (i % 11 === 0) setContactAttention(db, id, 'never', 3);
      if (i % 13 === 0) setContactKind(db, id, 'service', 2);
    }
    const attention = contactAttentionOf(db, ids);
    const totals = { always: 0, priorities: 0, never: 0 };
    for (const id of ids) {
      const sources = contactAttentionSources(db, id)!;
      const expected = attention.get(id)!;
      expect(sources.level).toBe(expected.level);
      expect(sources.afterReset).toBe(expected.inherited.level);
      expect(sources.rows[0]!.source.kind).toBe(expected.source.kind);
      expect(sources.rows.filter((row) => row.decides)).toHaveLength(1);
      totals[expected.level]++;
    }
    expect(attentionGroups(db).levelTotals).toEqual(totals);
  } finally {
    db.close();
  }
});
