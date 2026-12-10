import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db';
import { activateGoogleContacts } from '../db/google/googleContactsAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { GOOGLE_CONTACTS_STREAM, parseGoogleContactsCheckpoint } from '../connectors/google-contacts/source-connector';
import type { PeoplePage } from '../connectors/google-contacts/source-client';
import type { GoogleContactGroupsPage } from '../connectors/google-contacts/groups-client';
import { runGoogleContactsSource } from './googleContactsSourceDriver';

const card = (key: string) => ({
  resourceName: `people/${key}`,
  names: [{ displayName: key }],
  metadata: { sources: [{ type: 'CONTACT' }] },
});
describe('Google Contacts source driver', () => {
  it('acquires paged native groups and starred membership from held cards without creating local choices', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'me@example.com');
      const groupPages: Record<string, GoogleContactGroupsPage> = {
        '': {
          contactGroups: [
            {
              resourceName: 'contactGroups/a',
              name: 'Friends',
              groupType: 'USER_CONTACT_GROUP',
              memberCount: 1,
              metadata: { deleted: false, updateTime: null },
            },
            {
              resourceName: 'contactGroups/starred',
              name: 'Starred',
              groupType: 'SYSTEM_CONTACT_GROUP',
              memberCount: 1,
              metadata: { deleted: false, updateTime: null },
            },
          ],
          nextPageToken: 'two',
        },
        two: {
          contactGroups: [
            {
              resourceName: 'contactGroups/b',
              name: 'Friends',
              groupType: 'USER_CONTACT_GROUP',
              memberCount: 1,
              metadata: { deleted: false, updateTime: null },
            },
          ],
          nextPageToken: null,
        },
      };
      const requested: Array<string | undefined> = [];
      const client = {
        listConnections: async (): Promise<PeoplePage> => ({
          connections: [
            {
              ...card('one'),
              memberships: [
                { contactGroupMembership: { contactGroupResourceName: 'contactGroups/a' } },
                { contactGroupMembership: { contactGroupResourceName: 'contactGroups/starred' } },
              ],
            },
            {
              ...card('two'),
              memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/b' } }],
            },
          ],
          nextPageToken: null,
          nextSyncToken: 'sync',
        }),
        readContactGroupsPage: async ({ pageToken }: { pageToken?: string }): Promise<GoogleContactGroupsPage> => {
          requested.push(pageToken);
          return groupPages[pageToken ?? '']!;
        },
      };
      await runGoogleContactsSource(db, client, account, { signal: new AbortController().signal, phoneRegion: 'US' });
      expect(requested).toEqual([undefined, 'two']);
      expect(
        db
          .prepare(
            'SELECT native_group_id, member_total, complete, is_favorite FROM contact_imported_groups ORDER BY native_group_id',
          )
          .all(),
      ).toEqual([
        { native_group_id: 'contactGroups/a', member_total: 1, complete: 1, is_favorite: 0 },
        { native_group_id: 'contactGroups/b', member_total: 1, complete: 1, is_favorite: 0 },
        { native_group_id: 'contactGroups/starred', member_total: 1, complete: 1, is_favorite: 1 },
      ]);
      expect(
        db
          .prepare(
            'SELECT native_group_id, native_contact_key FROM contact_imported_group_members ORDER BY native_group_id',
          )
          .all(),
      ).toEqual([
        { native_group_id: 'contactGroups/a', native_contact_key: 'people/one' },
        { native_group_id: 'contactGroups/b', native_contact_key: 'people/two' },
        { native_group_id: 'contactGroups/starred', native_contact_key: 'people/one' },
      ]);
      expect(db.prepare('SELECT * FROM contact_group_members').all()).toEqual([]);
      expect(db.prepare('SELECT * FROM contact_profiles').all()).toEqual([]);
    } finally {
      db.close();
    }
  });
  it('keeps provider totals while marking missing card membership incomplete', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'me@example.com');
      await runGoogleContactsSource(
        db,
        {
          listConnections: async (): Promise<PeoplePage> => ({
            connections: [
              {
                ...card('one'),
                memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/team' } }],
              },
            ],
            nextPageToken: null,
            nextSyncToken: 'sync',
          }),
          readContactGroupsPage: async (): Promise<GoogleContactGroupsPage> => ({
            contactGroups: [
              {
                resourceName: 'contactGroups/team',
                name: 'Team',
                groupType: 'USER_CONTACT_GROUP',
                memberCount: 2,
                metadata: { deleted: false, updateTime: null },
              },
            ],
            nextPageToken: null,
          }),
        },
        account,
        { signal: new AbortController().signal, phoneRegion: 'US' },
      );
      expect(
        db
          .prepare('SELECT member_total, complete FROM contact_imported_groups WHERE native_group_id=?')
          .get('contactGroups/team'),
      ).toEqual({ member_total: 2, complete: 0 });
      expect(db.prepare('SELECT count(*) n FROM contact_imported_group_members').get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  });
  it('retains earlier imported facts and reports incompleteness when a later group page fails', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'me@example.com');
      let failSecondPage = false;
      const client = {
        listConnections: async (): Promise<PeoplePage> => ({
          connections: [
            {
              ...card('one'),
              memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/old' } }],
            },
          ],
          nextPageToken: null,
          nextSyncToken: 'sync',
        }),
        readContactGroupsPage: async ({ pageToken }: { pageToken?: string }): Promise<GoogleContactGroupsPage> => {
          if (failSecondPage && pageToken === 'two') throw new Error('group page unavailable');
          if (failSecondPage) return { contactGroups: [], nextPageToken: 'two' };
          return {
            contactGroups: [
              {
                resourceName: 'contactGroups/old',
                name: 'Old',
                groupType: 'USER_CONTACT_GROUP',
                memberCount: 1,
                metadata: { deleted: false, updateTime: null },
              },
            ],
            nextPageToken: null,
          };
        },
      };
      await runGoogleContactsSource(db, client, account, { signal: new AbortController().signal, phoneRegion: 'US' });
      failSecondPage = true;
      await expect(
        runGoogleContactsSource(db, client, account, {
          signal: new AbortController().signal,
          phoneRegion: 'US',
        }),
      ).rejects.toThrow('group page unavailable');
      expect(db.prepare('SELECT native_group_id FROM contact_imported_groups').all()).toEqual([
        { native_group_id: 'contactGroups/old' },
      ]);
      expect(
        db.prepare('SELECT complete FROM contact_imported_group_state WHERE account_id=?').get(account.id),
      ).toEqual({ complete: 0 });
    } finally {
      db.close();
    }
  });
  it('resumes a committed first page after a crash without duplicating cards, then catches up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-gcontacts-driver-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const account = activateGoogleContacts(db, 'Me@Example.COM');
      const abort = new AbortController();
      let requests = 0;
      const client = {
        readContactGroupsPage: async (): Promise<GoogleContactGroupsPage> => ({
          contactGroups: [],
          nextPageToken: null,
        }),
        listConnections: async ({
          pageToken,
          syncToken,
        }: {
          pageToken?: string;
          syncToken?: string;
        }): Promise<PeoplePage> => {
          requests++;
          if (syncToken === 'sync')
            return {
              connections: [{ resourceName: 'people/1', metadata: { deleted: true } }],
              nextPageToken: null,
              nextSyncToken: 'sync-2',
            };
          if (pageToken) return { connections: [card('2')], nextPageToken: null, nextSyncToken: 'sync' };
          return { connections: [card('1')], nextPageToken: 'next', nextSyncToken: null };
        },
      };
      await expect(
        runGoogleContactsSource(db, client, account, {
          signal: abort.signal,
          phoneRegion: 'US',
          afterAccept: async (envelope) => {
            if (envelope.sequence === 0) throw new Error('worker crashed after ack');
          },
        }),
      ).rejects.toThrow('worker crashed after ack');
      expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 1 });
      expect(parseGoogleContactsCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_CONTACTS_STREAM))?.page).toBe(
        'next',
      );
      const result = await runGoogleContactsSource(db, client, account, { signal: abort.signal, phoneRegion: 'US' });
      expect(result.contactsSeen).toBe(1);
      expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 2 });
      expect(requests).toBe(2);
      await runGoogleContactsSource(db, client, account, { signal: abort.signal, phoneRegion: 'US' });
      expect(
        db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(account.id),
      ).toEqual({ n: 1 });
      // The provider-deleted card is retained as Deleted at source; one card is current.
      expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 2 });
      expect(
        db
          .prepare(
            "SELECT count(*) n FROM google_contacts_cards k JOIN source_records r ON r.id=k.record_id AND r.state='live'",
          )
          .get(),
      ).toEqual({ n: 1 });
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('yields after one committed page, counts that page and resumes without re-publishing', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, 'me@example.com');
      const pages: Record<string, PeoplePage> = {
        '': { connections: [card('1')], nextPageToken: 'p2', nextSyncToken: null },
        p2: { connections: [card('2')], nextPageToken: 'p3', nextSyncToken: null },
        p3: { connections: [card('3')], nextPageToken: null, nextSyncToken: 'sync' },
      };
      const client = {
        readContactGroupsPage: async (): Promise<GoogleContactGroupsPage> => ({
          contactGroups: [],
          nextPageToken: null,
        }),
        listConnections: async ({ pageToken }: { pageToken?: string }): Promise<PeoplePage> => pages[pageToken ?? '']!,
      };
      const slices: Array<{ yielded: boolean; counted: number; seen: number }> = [];
      for (let i = 0; i < 10; i++) {
        let seen = 0;
        const result = await runGoogleContactsSource(db, client, account, {
          signal: new AbortController().signal,
          phoneRegion: 'US',
          maxCommittedPages: 1,
          afterAccept: async (e) => {
            if (e.type === 'batch') seen += e.mutations.filter((m) => m.type === 'upsert').length;
          },
        });
        slices.push({ yielded: result.yielded === true, counted: result.contactsSeen, seen });
        if (!result.yielded) break;
      }
      expect(slices[0]).toEqual({ yielded: true, counted: 1, seen: 1 });
      expect(slices.at(-1)?.yielded).toBe(false);
      for (const slice of slices) expect(slice.counted).toBe(slice.seen);
      expect(db.prepare('SELECT count(*) n FROM google_contacts_cards').get()).toEqual({ n: 3 });
      expect(db.prepare('SELECT max(revision) r FROM source_records WHERE account_id=?').get(account.id)).toEqual({
        r: 1,
      });
    } finally {
      db.close();
    }
  });
});
