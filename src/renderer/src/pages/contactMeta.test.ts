/** The Contact header's one meta line (align-contact-page-with-mocks). */
import { expect, it } from 'vitest';
import { formatListDate } from '../lib/listDate.js';
import { contactMetaParts } from './contactMeta.js';

const now = Date.parse('2026-10-25T18:00:00');
const at = Date.parse('2026-10-25T09:30:00');
const last = `Last ${formatListDate(at, false, now)}`;
const texts = (...args: Parameters<typeof contactMetaParts>): string[] => contactMetaParts(...args).map((p) => p.text);

it('names relationship, organization and last for a named Contact', () => {
  expect(texts({ relationship: 'Partner', organization: 'Morgan Studio', lastInteractionAt: at }, null, now)).toEqual([
    'Partner',
    'Morgan Studio',
    last,
  ]);
});

it('skips what is missing, with no empty part', () => {
  expect(texts({ relationship: 'Partner', organization: null, lastInteractionAt: at }, null, now)).toEqual([
    'Partner',
    last,
  ]);
  expect(texts({ relationship: null, organization: '  ', lastInteractionAt: null }, null, now)).toEqual([]);
});

it('says No name yet and counts suggestions for an unnamed Contact', () => {
  const unnamed = { nameKnown: false, relationship: 'Ignored', lastInteractionAt: at } as const;
  expect(texts(unnamed, 2, now)).toEqual(['No name yet', '2 name suggestions', last]);
  expect(texts(unnamed, 1, now)).toEqual(['No name yet', '1 name suggestion', last]);
  expect(texts(unnamed, 0, now)).toEqual(['No name yet', last]);
  expect(texts(unnamed, null, now)).toEqual(['No name yet', last]);
});

it('treats a Contact without nameKnown as named', () => {
  expect(texts({ relationship: 'Manager', lastInteractionAt: null }, 3, now)).toEqual(['Manager']);
});

it('keys each part for the header', () => {
  expect(
    contactMetaParts({ relationship: 'Partner', organization: 'Morgan Studio' }, null, now).map((p) => p.key),
  ).toEqual(['relationship', 'organization']);
  expect(contactMetaParts({ nameKnown: false }, 2, now).map((p) => p.key)).toEqual(['unnamed', 'suggestions']);
});
