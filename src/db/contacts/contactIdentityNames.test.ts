import { describe, expect, it } from 'vitest';
import { isPlaceholderName, nameKeyFor, NO_NAME, preferName, searchKeyFor, UNNAMED_CARD } from './contactIdentityNames';
import { open } from '../index';
import { getIdentity, upsertIdentity } from './contactIdentities';

it('treats empty, "(No name)", "(unnamed card)" and a Contact\'s own identity as placeholders', () => {
  expect(isPlaceholderName('   ', [])).toBe(true);
  expect(isPlaceholderName(NO_NAME, [])).toBe(true);
  expect(isPlaceholderName(UNNAMED_CARD, [])).toBe(true);
  expect(isPlaceholderName('Anna@Example.com', ['anna@example.com'])).toBe(true);
  expect(isPlaceholderName('+15085551234', ['+15085551234'])).toBe(true);
  expect(isPlaceholderName('(415) 555-2671', ['+14155552671'])).toBe(true);
  expect(isPlaceholderName('020 7946 0018', ['+442079460018'])).toBe(true);
});
it('gives "(unnamed card)" no name key and never lets it replace a name', () => {
  // Two folded tokens that are not generic: read as a name, it was same-name
  // evidence between every nameless card.
  expect(nameKeyFor(UNNAMED_CARD)).toBeNull();
  expect(preferName({ name: 'Ana Costa', source: 'card' }, { name: UNNAMED_CARD, source: 'card' })).toEqual({
    name: 'Ana Costa',
    source: 'card',
  });
  expect(preferName({ name: null, source: 'none' }, { name: UNNAMED_CARD, source: 'card' })).toEqual({
    name: null,
    source: 'none',
  });
});
it('keeps a real name, including one that only resembles an identity', () => {
  expect(isPlaceholderName('Anna Lima', ['anna@example.com'])).toBe(false);
  expect(isPlaceholderName('anna', ['anna@example.com'])).toBe(false);
  expect(isPlaceholderName('Studio 415', ['+14155552671'])).toBe(false);
});

describe('searchKeyFor: the words the people resolver matches', () => {
  const words = (key: string) => key.trim().split(' ');
  it('folds the observed name, and pads the key so a LIKE on " word" is a word prefix', () => {
    const key = searchKeyFor({ kind: 'email', value: 'jose.nunez@work.test' }, 'José Núñez-García');
    expect(key.startsWith(' ') && key.endsWith(' ')).toBe(true);
    expect(words(key)).toEqual(expect.arrayContaining(['jose', 'nunez', 'garcia', 'jose.nunez@work.test']));
  });
  it('keeps an email whole and its local-part words, but not its domain words', () => {
    const w = words(searchKeyFor({ kind: 'email', value: 'ana_costa@acme.test' }, null));
    expect(w).toEqual(expect.arrayContaining(['ana_costa@acme.test', 'ana', 'costa']));
    expect(w).not.toContain('acme');
  });
  it('writes a phone as the digits of every form a person types', () => {
    expect(words(searchKeyFor({ kind: 'phone', value: '+14155551234' }, null))).toEqual(
      expect.arrayContaining(['14155551234', '4155551234']),
    );
    expect(words(searchKeyFor({ kind: 'phone', value: '+442079460018' }, null))).toEqual(
      expect.arrayContaining(['442079460018', '02079460018']),
    );
  });
  it('gives a placeholder name no words, so "(No name)" never matches "name"', () => {
    expect(searchKeyFor({ kind: 'card', value: 'apple-contacts:x' }, NO_NAME).trim()).toBe('');
    expect(searchKeyFor({ kind: 'card', value: 'apple-contacts:x' }, UNNAMED_CARD).trim()).toBe('');
    expect(words(searchKeyFor({ kind: 'email', value: 'x@example.test' }, NO_NAME))).toEqual(['x@example.test', 'x']);
  });
  it('keeps a handle and its words, and a card by its name only', () => {
    expect(words(searchKeyFor({ kind: 'handle', value: 'Ana.C' }, null))).toEqual(
      expect.arrayContaining(['ana.c', 'ana', 'c']),
    );
    expect(words(searchKeyFor({ kind: 'card', value: 'apple-contacts:x' }, 'Ana Costa'))).toEqual(['ana', 'costa']);
  });
});

describe('upsertIdentity writes the search key', () => {
  it('on insert, on a name change and when an upgraded identity is seen again', () => {
    const db = open(':memory:');
    try {
      const ana = { kind: 'email' as const, value: 'ana@work.test' };
      upsertIdentity(db, ana, { name: null, source: 'none' }, 1);
      expect(getIdentity(db, ana)?.search_key).toBe(searchKeyFor(ana, null));
      upsertIdentity(db, ana, { name: 'Ana Costa', source: 'record' }, 2);
      expect(getIdentity(db, ana)?.search_key).toBe(searchKeyFor(ana, 'Ana Costa'));
      db.prepare('UPDATE contact_identities SET search_key=NULL').run();
      upsertIdentity(db, ana, { name: 'Ana Costa', source: 'record' }, 3);
      expect(getIdentity(db, ana)?.search_key).toBe(searchKeyFor(ana, 'Ana Costa'));
      expect(getIdentity(db, ana)?.updated_at).toBe(2);
    } finally {
      db.close();
    }
  });
});
