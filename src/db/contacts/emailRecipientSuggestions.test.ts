import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { upsertIdentity } from './contactIdentities';
import { setContactHidden } from './contactProfiles';
import { emailRecipientSuggestions } from './emailRecipientSuggestions';

const NOW = 1_700_000_000_000;
let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

/** An email identity as the projection records it from held mail, with its own Contact. */
function seen(address: string, name: string | null, kind: 'person' | 'service' = 'person'): string {
  const row = upsertIdentity(db, { kind: 'email', value: address }, { name, source: name ? 'record' : 'none' }, NOW);
  if (kind === 'service')
    db.prepare(
      "UPDATE contact_identities SET entity_kind='service' WHERE identity_kind='email' AND identity_value=?",
    ).run(address);
  return row.contact_id;
}
const addresses = (query: string, exclude: string[] = []) =>
  emailRecipientSuggestions(db, { query, exclude }).map((s) => s.address);

it('matches name, address and search key', () => {
  const ana = seen('ana@northwind.example', 'Ana Ruiz');
  seen('jose.alvarez@y.example', 'José Álvarez');
  seen('ben@y.example', null);
  expect(emailRecipientSuggestions(db, { query: 'ruiz', exclude: [] })).toEqual([
    { address: 'ana@northwind.example', name: 'Ana Ruiz', contactId: ana, kind: 'person' },
  ]);
  expect(addresses('NORTHWIND')).toEqual(['ana@northwind.example']);
  expect(emailRecipientSuggestions(db, { query: 'ben@', exclude: [] })).toEqual([
    { address: 'ben@y.example', name: null, contactId: expect.any(String), kind: 'person' },
  ]);
  // Only the folded search key finds an accented name typed without its accents.
  expect(addresses('jose alv')).toEqual(['jose.alvarez@y.example']);
  expect(addresses('álvarez')).toEqual(['jose.alvarez@y.example']);
  // The Contact's own name matches too, as People shows it.
  db.prepare("UPDATE contacts SET display_name='Ana Renamed' WHERE id=?").run(ana);
  expect(addresses('renamed')).toEqual(['ana@northwind.example']);
  expect(addresses('nobody')).toEqual([]);
  // Only email identities are suggested.
  upsertIdentity(db, { kind: 'phone', value: '+14155550100' }, { name: 'Ana Phone', source: 'record' }, NOW);
  expect(addresses('ana phone')).toEqual([]);
});

it('ranks persons before services, then prefix matches', () => {
  seen('news@anabank.example', 'Anabank News', 'service');
  seen('maria@x.example', 'Maria Ana');
  seen('zed@x.example', 'Ana Zed');
  seen('ana.b@x.example', null);
  seen('bob@ana.example', 'Bob');
  expect(addresses('ana')).toEqual([
    // Persons whose name or address starts with the text, then other persons, then services; each by name.
    'zed@x.example',
    'ana.b@x.example',
    'bob@ana.example',
    'maria@x.example',
    'news@anabank.example',
  ]);
});

it('matches and ranks a Contact name with accents, folded like the search key', () => {
  const emile = seen('em@x.example', null);
  db.prepare("UPDATE contacts SET display_name='Émile Zola' WHERE id=?").run(emile);
  seen('zz@x.example', 'Bob Émile');
  // "Émile Zola" starts with the text, so it ranks above "Bob Émile", which sorts first by name.
  expect(addresses('émile')).toEqual(['em@x.example', 'zz@x.example']);
  expect(addresses('EMILE')).toEqual(['em@x.example', 'zz@x.example']);
  expect(addresses('zola')).toEqual(['em@x.example']);
});

it('excludes listed addresses case-insensitively', () => {
  seen('ana@northwind.example', 'Ana Ruiz');
  seen('ana.b@x.example', 'Ana Bell');
  expect(addresses('ana', ['ANA@Northwind.Example'])).toEqual(['ana.b@x.example']);
  expect(addresses('ana', ['ana@northwind.example', 'Ana.B@x.example'])).toEqual([]);
});

it('skips hidden contacts like People', () => {
  const ana = seen('ana@northwind.example', 'Ana Ruiz');
  seen('ana.b@x.example', 'Ana Bell');
  // Delete contact… on a Contact built from records hides it, as Hide does.
  setContactHidden(db, ana, true, NOW + 1);
  expect(addresses('ana')).toEqual(['ana.b@x.example']);
  setContactHidden(db, ana, false, NOW + 2);
  expect(addresses('ana')).toEqual(['ana.b@x.example', 'ana@northwind.example']);
});

it('returns at most 8', () => {
  for (let n = 0; n < 12; n++) seen(`ana${n}@x.example`, null);
  expect(addresses('ana')).toHaveLength(8);
});

it('refuses out-of-bounds input and answers nothing for under 2 characters', () => {
  seen('ana@northwind.example', 'Ana Ruiz');
  expect(addresses(' a ')).toEqual([]);
  expect(() => addresses('a'.repeat(257))).toThrow('invalid-email-recipient-query');
  expect(() =>
    addresses(
      'ana',
      Array.from({ length: 201 }, (_, n) => `x${n}@x.example`),
    ),
  ).toThrow('invalid-email-recipient-query');
});
