import { describe, expect, it } from 'vitest';
import { open } from '../index';
import { ensureSourceAccount, setSourceEnabled } from '../source/sourceAccounts';
import { importedGroupId, publishImportedGroupSnapshot } from './contactImportedGroups';
import { importedContactIdsOfGroup } from './contactImportedGroups';
import {
  addToGroup,
  allContactGroupSummaries,
  attentionGroups,
  createGroup,
  listGroups,
  resolveContactGroup,
  setGroupLevel,
} from './contactGroups';
import { listPeopleByGroup, listPeopleFavoritesPage } from './contacts';
import { removeChatFavorite, setChatFavorite } from '../chat/chatLocalState';
import { listChatFavorites } from '../chat/chatFavorites';
import { chatFavoriteState } from '../chat/chatTargetState';
import { insertCreatedContact } from './contactProfiles';
import { stepContactProjection } from './contactProjection';
import { seedRecord } from '../rag/testing';
import { groupsOfContact } from './contactGroups';
import { UNKNOWN_GROUP } from '../../mcp/tools/scope';

describe('Contact Group pages', () => {
  it('resolves held membership in a group beyond the first page', async () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'apple-contacts', 'paging-apple');
      setSourceEnabled(db, account.id, true);
      const card = seedRecord(db, 'apple-contacts', 'far-card', { accountKey: 'paging-apple' });
      await stepContactProjection(db, 'US');
      const contactId = db
        .prepare("SELECT contact_id FROM contact_identity_holders WHERE identity_kind='card' AND identity_value=?")
        .pluck()
        .get(card.id) as string;
      const generation = String(
        db.prepare('SELECT generation FROM source_connections WHERE account_id=?').pluck().get(account.id) as number,
      );
      const groups = Array.from({ length: 61 }, (_, index) => ({
        nativeGroupId: `apple-${String(index).padStart(3, '0')}`,
        name: `Team ${String(index).padStart(3, '0')}`,
        nativeMemberCardKeys: index === 55 ? ['far-card'] : [],
        memberTotal: index === 55 ? 1 : 0,
        membersComplete: true,
        isFavorite: false,
      }));
      expect(
        publishImportedGroupSnapshot(db, {
          source: 'apple-contacts',
          accountId: account.id,
          accountKey: account.account_key,
          generation,
          complete: true,
          groups,
        }),
      ).toBe(true);
      const farId = importedGroupId('apple-contacts', account.account_key, groups[55]!.nativeGroupId);
      expect(listGroups(db).groups.find((group) => group.id === farId)).toBeUndefined();
      expect(groupsOfContact(db, contactId).map((group) => group.id)).toContain(farId);
      expect(groupsOfContact(db, contactId).find((group) => group.id === farId)?.rank).toBe(55);
      expect(importedContactIdsOfGroup(db, farId)).toContain(contactId);
      expect(() => addToGroup(db, farId, contactId, 42)).toThrow('imported-group-read-only');
      expect(allContactGroupSummaries(db).find((group) => group.name === 'Team 055')?.memberCount).toBe(1);
    } finally {
      db.close();
    }
  });

  it('invalidates a continuation when a local group membership changes', () => {
    const db = open(':memory:');
    try {
      const groups = Array.from({ length: 51 }, (_, index) => createGroup(db, `Group ${index}`, index));
      const first = listGroups(db);
      expect(first.groups).toHaveLength(50);
      const contact = db.transaction(() => insertCreatedContact(db, { name: 'A Person' }, 100))();
      addToGroup(db, groups[50]!.id, contact.contactId, 101);
      expect(() => listGroups(db, { cursor: first.nextCursor! })).toThrow('groups-changed');
    } finally {
      db.close();
    }
  });

  it('walks more than 50 equally named imported groups without omission or unbounded reads', () => {
    const db = open(':memory:');
    try {
      const account = ensureSourceAccount(db, 'google-contacts', 'paging@example.test');
      setSourceEnabled(db, account.id, true);
      const generation = String(
        (
          db.prepare('SELECT generation FROM source_connections WHERE account_id=?').get(account.id) as {
            generation: number;
          }
        ).generation,
      );
      const groups = Array.from({ length: 121 }, (_, index) => ({
        nativeGroupId: `groups/${String(index).padStart(3, '0')}`,
        name: 'Team',
        nativeMemberCardKeys: [],
        memberTotal: 0,
        membersComplete: true,
        isFavorite: false,
      }));
      expect(
        publishImportedGroupSnapshot(db, {
          source: 'google-contacts',
          accountId: account.id,
          accountKey: account.account_key,
          generation,
          complete: true,
          groups,
        }),
      ).toBe(true);

      const first = listGroups(db);
      expect(first.groups).toHaveLength(50);
      expect(first.nextCursor).toEqual(expect.any(String));
      const second = listGroups(db, { cursor: first.nextCursor! });
      const third = listGroups(db, { cursor: second.nextCursor! });
      expect(second.groups).toHaveLength(50);
      expect(third.groups).toHaveLength(21);
      expect(third.nextCursor).toBeNull();
      expect([...first.groups, ...second.groups, ...third.groups].map((group) => group.id)).toEqual(
        groups.map((group) => importedGroupId('google-contacts', account.account_key, group.nativeGroupId)),
      );

      const attention = attentionGroups(db);
      expect(attention.view.groups).toHaveLength(46);
      expect(attention.rows.filter((row) => row.id.startsWith('imported:'))).toHaveLength(46);
      expect(attention.rows.filter((row) => !row.id.startsWith('imported:')).map((row) => row.id)).toEqual([
        'favorites',
        'services',
        'everyone',
        'unknown',
      ]);
      expect(attention.rows).toHaveLength(50);
      expect(attention.nextCursor).toEqual(attention.view.nextCursor);
      const attentionSecond = attentionGroups(db, { cursor: attention.nextCursor! });
      expect(attentionSecond.view.groups).toHaveLength(50);
      expect(attentionSecond.rows).toHaveLength(50);
      expect(attentionSecond.rows.filter((row) => row.id.startsWith('imported:'))).toHaveLength(50);
      const attentionThird = attentionGroups(db, { cursor: attentionSecond.nextCursor! });
      expect(attentionThird.rows).toHaveLength(25);
      expect(attentionThird.nextCursor).toBeNull();
      expect(
        [attention, attentionSecond, attentionThird]
          .flatMap((page) => page.rows)
          .filter((row) => row.id.startsWith('imported:'))
          .map((row) => row.id),
      ).toEqual(groups.map((group) => importedGroupId('google-contacts', account.account_key, group.nativeGroupId)));
      const builtinCount = attention.rows.length - attention.view.groups.length;
      expect(() => attentionGroups(db, { limit: builtinCount - 1 })).toThrow();
      const builtinOnly = attentionGroups(db, { limit: builtinCount });
      expect(builtinOnly.rows).toHaveLength(builtinCount);
      expect(builtinOnly.view.groups).toHaveLength(0);
      expect(attentionGroups(db, { cursor: builtinOnly.nextCursor!, limit: 3 }).view.groups).toHaveLength(3);
      expect(allContactGroupSummaries(db)).toHaveLength(121);
      const people = listPeopleByGroup(db, { filter: 'people' });
      expect(people.sections).toHaveLength(50);
      expect(listPeopleByGroup(db, { filter: 'people', cursor: people.nextCursor! }).sections).toHaveLength(50);
      expect(() => listPeopleByGroup(db, { filter: 'services', cursor: people.nextCursor! })).toThrow();

      const farId = importedGroupId('google-contacts', account.account_key, groups[100]!.nativeGroupId);
      expect(resolveContactGroup(db, `Team [${farId}]`).id).toBe(farId);
      setGroupLevel(db, farId, 'quiet', 42);
      expect(resolveContactGroup(db, `Team [${farId}]`).level).toBe('quiet');
      const beforeReplacement = listGroups(db).nextCursor!;

      expect(
        publishImportedGroupSnapshot(db, {
          source: 'google-contacts',
          accountId: account.id,
          accountKey: account.account_key,
          generation,
          complete: true,
          groups: groups.map((group, index) =>
            index === 0 ? { ...group, name: 'Renamed' } : index === 100 ? { ...group, name: 'Distant' } : group,
          ),
        }),
      ).toBe(true);
      expect(UNKNOWN_GROUP(db, 'Missing')).toContain('Distant');
      expect(() => listGroups(db, { cursor: beforeReplacement })).toThrow('groups-changed');
    } finally {
      db.close();
    }
  });
});

/** Test-only: Contact `contactId` took part in one held gmail record at `at`. */
function interact(db: ReturnType<typeof open>, contactId: string, at: number, key = contactId): void {
  const record = seedRecord(db, 'gmail', `fav-${key}`);
  const value = `${key}@example.test`;
  db.prepare(
    "INSERT OR IGNORE INTO contact_identity_holders(identity_kind,identity_value,contact_id,shared) VALUES('email',?,?,0)",
  ).run(value, contactId);
  db.prepare(
    `INSERT INTO source_participant_identifiers(record_id,ordinal,role,kind,value,normalized_value,source_timestamp,
      source_context,self,resource,source_revision,connection_generation,identity_kind,identity_value)
     VALUES(?,0,'from','email',?,?,?,'personal',0,0,?,0,'email',?)`,
  ).run(record.id, value, value, at, record.revision, value);
}

describe('People Favorites pages', () => {
  it('pages 64 favorites recent-first at 50 rows with an exact total and no repeats', () => {
    const db = open(':memory:');
    try {
      const ids: string[] = [];
      for (let i = 0; i < 64; i++) {
        // Alphabetical order is the reverse of interaction order.
        const { contactId } = insertCreatedContact(db, { name: `Person ${String(99 - i).padStart(2, '0')}` }, 1);
        ids.push(contactId);
        if (i < 60) interact(db, contactId, 1_000 + i);
        setChatFavorite(db, { kind: 'contact', contactId }, true, 2);
      }
      // Not a favorite: never listed.
      insertCreatedContact(db, { name: 'Aaron Outsider' }, 1);
      const first = listPeopleFavoritesPage(db, { now: 10_000 });
      expect(first.total).toBe(64);
      expect(first.items).toHaveLength(50);
      expect(first.items[0]!.id).toBe(ids[59]);
      expect(first.items[0]!.favoriteOrigins).toEqual([{ kind: 'brief' }]);
      expect(first.nextCursor).not.toBeNull();
      const second = listPeopleFavoritesPage(db, { cursor: first.nextCursor!, now: 10_000 });
      expect(second.items).toHaveLength(14);
      expect(second.nextCursor).toBeNull();
      const all = [...first.items, ...second.items].map((c) => c.id);
      expect(new Set(all).size).toBe(64);
      // Undated favorites come last, by folded name then ID.
      expect(all.slice(60)).toEqual([ids[63], ids[62], ids[61], ids[60]]);
    } finally {
      db.close();
    }
  });

  it('refuses a continuation after the favorite set changes, so the view requests a fresh page', () => {
    const db = open(':memory:');
    try {
      for (let i = 0; i < 51; i++) {
        const { contactId } = insertCreatedContact(db, { name: `P${i}` }, 1);
        setChatFavorite(db, { kind: 'contact', contactId }, true, 2);
      }
      const first = listPeopleFavoritesPage(db, { now: 10 });
      const { contactId } = insertCreatedContact(db, { name: 'Late' }, 1);
      setChatFavorite(db, { kind: 'contact', contactId }, true, 3);
      expect(() => listPeopleFavoritesPage(db, { cursor: first.nextCursor!, now: 10 })).toThrow('favorites-changed');
      expect(() => listPeopleFavoritesPage(db, { cursor: 'not a cursor', now: 10 })).toThrow(
        'invalid-favorites-cursor',
      );
    } finally {
      db.close();
    }
  });

  it('shows a merged Contact once, keeps an Unknown favorite Unknown, and ignores message stars', () => {
    const db = open(':memory:');
    try {
      const a = insertCreatedContact(db, { name: 'Ana' }, 1).contactId;
      const b = insertCreatedContact(db, { name: 'Ana Old' }, 1).contactId;
      setChatFavorite(db, { kind: 'contact', contactId: a }, true, 2);
      // The older ID was merged into Ana and its favorite row still names it.
      db.prepare(
        `INSERT INTO chat_favorites(id,target_key,kind,contact_id,created_at) VALUES('old','["contact","${b}"]','contact',?,3)`,
      ).run(b);
      db.prepare('INSERT INTO contact_id_redirects(old_contact_id,contact_id,created_at) VALUES(?,?,4)').run(b, a);
      db.prepare('DELETE FROM contact_identities WHERE contact_id=?').run(b);
      db.prepare('DELETE FROM contact_identity_holders WHERE contact_id=?').run(b);
      db.prepare('DELETE FROM contacts WHERE id=?').run(b);
      // A Contact with no qualifying evidence stays Unknown even as a favorite.
      const unknown = insertCreatedContact(db, { name: 'u@example.test' }, 1).contactId;
      setChatFavorite(db, { kind: 'contact', contactId: unknown }, true, 2);
      const page = listPeopleFavoritesPage(db, { now: 10 });
      expect(page.items.map((c) => c.id).sort()).toEqual([a, unknown].sort());
      expect(page.total).toBe(2);
      // A starred search or conversation is not a Contact favorite.
      db.prepare(
        `INSERT INTO chat_favorites(id,target_key,kind,query,created_at) VALUES('s','["search","ana"]','search','ana',5)`,
      ).run();
      expect(listPeopleFavoritesPage(db, { now: 10 }).total).toBe(2);
    } finally {
      db.close();
    }
  });

  it('uses a Google star by default and keeps a Brief opt-out after the source refreshes', async () => {
    const db = open(':memory:');
    try {
      const card = seedRecord(db, 'google-contacts', 'starred-card');
      setSourceEnabled(db, card.account_id, true);
      for (let n = 0; n < 40; n++) await stepContactProjection(db, 'US');
      const account = db
        .prepare(
          'SELECT a.account_key accountKey,c.generation generation FROM source_accounts a JOIN source_connections c ON c.account_id=a.id WHERE a.id=?',
        )
        .get(card.account_id) as { accountKey: string; generation: number };
      const refresh = () =>
        publishImportedGroupSnapshot(db, {
          source: 'google-contacts',
          accountId: card.account_id,
          accountKey: account.accountKey,
          generation: String(account.generation),
          complete: true,
          groups: [
            {
              nativeGroupId: 'contactGroups/starred',
              name: 'Starred',
              nativeMemberCardKeys: [card.native_key],
              memberTotal: 1,
              membersComplete: true,
              isFavorite: true,
            },
          ],
        });
      expect(refresh()).toBe(true);
      const contactId = db
        .prepare('SELECT contact_id FROM contact_source_cards WHERE record_id=?')
        .pluck()
        .get(card.id) as string;
      const target = { kind: 'contact', contactId } as const;
      const rail = () => listChatFavorites(db, { scope: { sources: [], accountIds: [] } }).items;
      expect(listPeopleFavoritesPage(db).items.map((item) => item.id)).toEqual([contactId]);
      expect(chatFavoriteState(db, target)).toBe(true);
      expect(rail()).toMatchObject([{ target, origins: ['provider'] }]);
      const older = 'older-local-favorite';
      db.prepare('INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES(?,?,1,1)').run(
        older,
        'Older local favorite',
      );
      setChatFavorite(db, { kind: 'contact', contactId: older }, true, 1);
      setChatFavorite(db, target, false, 2);
      db.prepare('INSERT INTO contact_id_redirects VALUES(?,?,?)').run(older, contactId, 3);
      db.prepare('DELETE FROM contacts WHERE id=?').run(older);
      expect(refresh()).toBe(true);
      expect(listPeopleFavoritesPage(db).total).toBe(0);
      expect(chatFavoriteState(db, target)).toBe(false);
      expect(rail()).toEqual([]);
      expect(db.prepare('SELECT native_contact_key FROM contact_imported_group_members').pluck().all()).toEqual([
        card.native_key,
      ]);
      setChatFavorite(db, target, true, 3);
      const both = listPeopleFavoritesPage(db, { now: 10 });
      expect(both.items).toHaveLength(1);
      expect(both.items[0]!.favoriteOrigins).toEqual([
        { kind: 'brief' },
        { kind: 'google-contacts', accountId: card.account_id, accountLabel: expect.any(String), readOnly: true },
      ]);
      expect(both.incompleteSources).toEqual([]);
      expect(rail()).toMatchObject([{ target, origins: ['local', 'provider'] }]);
      removeChatFavorite(db, rail()[0]!.localId!, 4);
      expect(listPeopleFavoritesPage(db).total).toBe(0);
      expect(rail()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
