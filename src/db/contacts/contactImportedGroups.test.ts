import { describe, expect, it } from 'vitest';
import type { ImportedGroupSnapshot } from '../../shared/web/contactRecognition';
import { open } from '../index';
import { activateGoogleContacts } from '../google/googleContactsAccounts';
import { setSourceEnabled } from '../source/sourceAccounts';
import { contactImportedGroupSignature, importedGroupId, publishImportedGroupSnapshot } from './contactImportedGroups';
import { createGroup, listGroups, listPinnedGroupsPage, setContactGroupPresentation } from './contactGroups';

describe('imported Google group snapshot publication', () => {
  it('replaces complete native IDs and memberships atomically, including an empty snapshot', () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'owner@example.com');
      const base: ImportedGroupSnapshot = {
        source: 'google-contacts',
        accountId: account.id,
        accountKey: account.key,
        generation: String(account.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'contactGroups/one',
            name: 'Friends',
            nativeMemberCardKeys: ['people/a'],
            memberTotal: 1,
            membersComplete: true,
            isFavorite: false,
          },
          {
            nativeGroupId: 'contactGroups/two',
            name: 'Friends',
            nativeMemberCardKeys: ['people/b'],
            memberTotal: 1,
            membersComplete: true,
            isFavorite: false,
          },
          {
            nativeGroupId: 'contactGroups/starred',
            name: 'Starred',
            nativeMemberCardKeys: ['people/a'],
            memberTotal: 1,
            membersComplete: true,
            isFavorite: true,
          },
        ],
      };
      expect(publishImportedGroupSnapshot(db, base)).toBe(true);
      expect(
        db
          .prepare('SELECT native_group_id, name, is_favorite FROM contact_imported_groups ORDER BY native_group_id')
          .all(),
      ).toEqual([
        { native_group_id: 'contactGroups/one', name: 'Friends', is_favorite: 0 },
        { native_group_id: 'contactGroups/starred', name: 'Starred', is_favorite: 1 },
        { native_group_id: 'contactGroups/two', name: 'Friends', is_favorite: 0 },
      ]);
      expect(
        db
          .prepare(
            'SELECT native_group_id, native_contact_key FROM contact_imported_group_members ORDER BY native_group_id',
          )
          .all(),
      ).toEqual([
        { native_group_id: 'contactGroups/one', native_contact_key: 'people/a' },
        { native_group_id: 'contactGroups/starred', native_contact_key: 'people/a' },
        { native_group_id: 'contactGroups/two', native_contact_key: 'people/b' },
      ]);

      db.prepare(
        `INSERT INTO contact_imported_group_settings
        (source,account_key,native_group_id,attention,updated_at) VALUES(?,?,?,?,?)`,
      ).run('google-contacts', account.key, 'contactGroups/one', 'never', 123);
      expect(
        publishImportedGroupSnapshot(db, {
          ...base,
          groups: [{ ...base.groups[0]!, name: 'Colleagues' }, ...base.groups.slice(1)],
        }),
      ).toBe(true);
      expect(
        db
          .prepare(
            `SELECT attention FROM contact_imported_group_settings
        WHERE source=? AND account_key=? AND native_group_id=?`,
          )
          .get('google-contacts', account.key, 'contactGroups/one'),
      ).toEqual({ attention: 'never' });
      expect(
        db.prepare('SELECT name FROM contact_imported_groups WHERE native_group_id=?').get('contactGroups/one'),
      ).toEqual({ name: 'Colleagues' });

      expect(publishImportedGroupSnapshot(db, { ...base, groups: [] })).toBe(true);
      expect(db.prepare('SELECT * FROM contact_imported_groups').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM contact_imported_group_members').all()).toEqual([]);
      expect(
        db.prepare('SELECT complete FROM contact_imported_group_state WHERE account_id=?').get(account.id),
      ).toEqual({ complete: 1 });
    } finally {
      db.close();
    }
  });

  it('preserves last facts on incomplete or invalid snapshots and rejects stale account generations', () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'owner@example.com');
      const initial: ImportedGroupSnapshot = {
        source: 'google-contacts',
        accountId: account.id,
        accountKey: account.key,
        generation: String(account.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'contactGroups/team',
            name: 'Team',
            nativeMemberCardKeys: ['people/a'],
            memberTotal: 2,
            membersComplete: false,
            isFavorite: false,
          },
        ],
      };
      expect(publishImportedGroupSnapshot(db, initial)).toBe(true);
      const facts = () =>
        db.prepare('SELECT native_group_id, name, member_total, complete FROM contact_imported_groups').all();
      const before = facts();
      expect(publishImportedGroupSnapshot(db, { ...initial, complete: false, groups: [] })).toBe(false);
      expect(facts()).toEqual(before);
      expect(
        db.prepare('SELECT complete FROM contact_imported_group_state WHERE account_id=?').get(account.id),
      ).toEqual({ complete: 0 });

      expect(
        publishImportedGroupSnapshot(db, {
          ...initial,
          groups: [{ ...initial.groups[0]!, nativeGroupId: 'contactGroups/other', name: '' }],
        }),
      ).toBe(false);
      expect(facts()).toEqual(before);
      expect(
        publishImportedGroupSnapshot(db, { ...initial, groups: [null as unknown as (typeof initial.groups)[number]] }),
      ).toBe(false);
      expect(facts()).toEqual(before);

      setSourceEnabled(db, account.id, false);
      expect(publishImportedGroupSnapshot(db, { ...initial, groups: [] })).toBe(false);
      expect(facts()).toEqual(before);
      setSourceEnabled(db, account.id, true);
      expect(publishImportedGroupSnapshot(db, { ...initial, groups: [] })).toBe(false);
      expect(facts()).toEqual(before);
      db.prepare('DELETE FROM source_accounts WHERE id=?').run(account.id);
      const replacement = activateGoogleContacts(db, account.key);
      expect(replacement.id).not.toBe(account.id);
      expect(publishImportedGroupSnapshot(db, initial)).toBe(false);
      expect(db.prepare('SELECT count(*) n FROM contact_imported_groups').get()).toEqual({ n: 0 });
    } finally {
      db.close();
    }
  });

  it('signs names, favorite flags and equal-total member swaps without the acquisition timestamp', () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'owner@example.com');
      const base: ImportedGroupSnapshot = {
        source: 'google-contacts',
        accountId: account.id,
        accountKey: account.key,
        generation: String(account.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'contactGroups/team',
            name: 'Team',
            nativeMemberCardKeys: ['people/a'],
            memberTotal: 1,
            membersComplete: true,
            isFavorite: false,
          },
        ],
      };
      expect(publishImportedGroupSnapshot(db, base)).toBe(true);
      const original = contactImportedGroupSignature(db, account.id);
      expect(publishImportedGroupSnapshot(db, base)).toBe(true);
      expect(contactImportedGroupSignature(db, account.id)).toBe(original);
      expect(publishImportedGroupSnapshot(db, { ...base, groups: [{ ...base.groups[0]!, name: 'Crew' }] })).toBe(true);
      const renamed = contactImportedGroupSignature(db, account.id);
      expect(renamed).not.toBe(original);
      expect(
        publishImportedGroupSnapshot(db, {
          ...base,
          groups: [{ ...base.groups[0]!, nativeMemberCardKeys: ['people/b'] }],
        }),
      ).toBe(true);
      const swapped = contactImportedGroupSignature(db, account.id);
      expect(swapped).not.toBe(original);
      expect(swapped).not.toBe(renamed);
      expect(publishImportedGroupSnapshot(db, { ...base, groups: [{ ...base.groups[0]!, isFavorite: true }] })).toBe(
        true,
      );
      expect(contactImportedGroupSignature(db, account.id)).not.toBe(swapped);
    } finally {
      db.close();
    }
  });
});

describe('imported Group pins (refresh-people-and-suggest-groups D2)', () => {
  it('pins an imported Group into Favorites without changing its source membership or attention', () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'owner@example.com');
      const snapshot: ImportedGroupSnapshot = {
        source: 'google-contacts',
        accountId: account.id,
        accountKey: account.key,
        generation: String(account.generation),
        complete: true,
        groups: [
          {
            nativeGroupId: 'contactGroups/team',
            name: 'Product team',
            nativeMemberCardKeys: ['people/a'],
            memberTotal: 1,
            membersComplete: true,
            isFavorite: false,
          },
        ],
      };
      expect(publishImportedGroupSnapshot(db, snapshot)).toBe(true);
      const local = createGroup(db, 'Product team', 1);
      const id = importedGroupId('google-contacts', account.key, 'contactGroups/team');
      const membersBefore = db.prepare('SELECT * FROM contact_imported_group_members').all();
      expect(listPinnedGroupsPage(db).groups).toEqual([]);
      setContactGroupPresentation(db, { groupId: id, favorite: true }, 5);
      const pinned = listPinnedGroupsPage(db);
      expect(pinned.total).toBe(1);
      expect(pinned.groups).toEqual([
        expect.objectContaining({
          id,
          origin: 'imported',
          source: 'google-contacts',
          accountKey: account.key,
          favorite: true,
        }),
      ]);
      expect(db.prepare('SELECT * FROM contact_imported_group_members').all()).toEqual(membersBefore);
      expect(db.prepare('SELECT count(*) n FROM contact_imported_group_settings').get()).toEqual({ n: 0 });
      // Same names stay distinct identities with origin labels; nothing merges.
      const listed = listGroups(db).groups.filter((g) => g.name === 'Product team');
      expect(listed.map((g) => [g.id, g.origin ?? 'local', g.favorite ?? false])).toEqual([
        [local.id, 'local', false],
        [id, 'imported', true],
      ]);
      // An imported Group is always secondary: it cannot be archived.
      expect(() => setContactGroupPresentation(db, { groupId: id, archived: true }, 6)).toThrow(
        'imported-group-read-only',
      );
      setContactGroupPresentation(db, { groupId: id, favorite: false }, 7);
      expect(listPinnedGroupsPage(db).groups).toEqual([]);
    } finally {
      db.close();
    }
  });
});
