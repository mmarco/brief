/**
 * The document entry (complete-uat-ws10-navigation-recovery D5): the first opening of the visit a renderer document
 * starts at (launch restoration, a crash reload) marks nothing read on display. It ends once the trail leaves that
 * visit or another opening is made in it.
 */
import { beforeEach, expect, it } from 'vitest';
import { beginDocumentEntry, holdsEntryOpening } from './launchEntry';

beforeEach(() => beginDocumentEntry('visit-1'));

it('the first visit is the entry', () => {
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(true);
  // The same opening is still the entry (a re-render, a revalidation).
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(true);
});

it('a user action ends it: another opening in the entry visit marks normally, and so does the first one later', () => {
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(true);
  expect(holdsEntryOpening('visit-1', 'gmail:b')).toBe(false);
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(false);
});

it('leaving the visit ends it', () => {
  expect(holdsEntryOpening('visit-2', 'gmail:a')).toBe(false);
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(false);
});

it('a later Back to that visit marks normally', () => {
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(true);
  expect(holdsEntryOpening('visit-2', 'gmail:c')).toBe(false);
  // Back returns to visit-1: the entry is over.
  expect(holdsEntryOpening('visit-1', 'gmail:a')).toBe(false);
});

it('no visit (a host outside the trail) never holds', () => {
  expect(holdsEntryOpening(undefined, 'gmail:a')).toBe(false);
});
