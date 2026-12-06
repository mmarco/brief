import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { validateAppleNotesPayload } from './apple-notes';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture as a pinned note in a nested folder. */
const full = variant(fixturePayload('n1', 'apple-notes'), (d) => {
  d.folderKey = 'folder-2';
  d.folderName = 'Projects';
  d.folderParentKey = 'folder-1';
  d.pinned = true;
  d.createdAt = null;
});
const check = (edit: Edit): string | null => refusal(() => validateAppleNotesPayload(variant(full, edit)));

describe('validateAppleNotesPayload', () => {
  it('accepts the acceptance fixture (no folder) and a pinned note in a nested folder', () => {
    expect(refusal(() => validateAppleNotesPayload(variant(fixturePayload('n1', 'apple-notes'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a note without a store epoch', (d) => (d.storeEpoch = ''), 'empty-key'],
    ['a note without an account', (d) => delete d.accountKey, 'invalid-text'],
    ['a folder key that is not text', (d) => (d.folderKey = 2), 'invalid-text'],
    ['a folder name that is not text', (d) => (d.folderName = true), 'invalid-text'],
    ['a parent folder key that is not text', (d) => (d.folderParentKey = {}), 'invalid-text'],
    ['a folder name without a folder', (d) => (d.folderKey = null), 'orphan-folder-metadata'],
    [
      'a parent folder without a folder',
      (d) => ((d.folderKey = null), (d.folderName = null)),
      'orphan-folder-metadata',
    ],
    ['a pinned flag that is not a boolean', (d) => (d.pinned = 'yes'), 'invalid-note-pinned'],
    ['a creation date that is not an integer', (d) => (d.createdAt = 1.5), 'invalid-date'],
    ['a modification date given as text', (d) => (d.modifiedAt = '2026-09-01'), 'invalid-date'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
