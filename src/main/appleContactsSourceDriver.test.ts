import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import type { RawContact } from '../connectors/apple-contacts/rawContact';
import type { IcloudContactGroup, IcloudContactsReads } from '../connectors/apple-contacts/source-client';
import { rawContactOf } from '../connectors/apple-contacts/browser/client';
import { runAppleContactsSource } from './appleContactsSourceDriver';
import { LOCAL_CONTACTS_CARDS } from './testing/appleContactsSeed';

const ADDRESS = 'ada@icloud.example';
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fake client of the acquisition seam: every card of `cards`, and no removal. */
function fakeClient(cards: readonly RawContact[]): IcloudContactsReads {
  const tokens = { syncToken: 's1', prefToken: 'p1' };
  return {
    account: async () => ADDRESS,
    cards: async () => ({ cards: [...cards], listed: cards.length, ...tokens }),
    removedSince: async () => ({ removed: [], ...tokens }),
  };
}

it('publishes Apple cards without touching canonical Contacts and preserves shared phones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    db.prepare(
      "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy Person',1,1)",
    ).run();
    const account = ensureSourceAccount(db, 'apple-contacts', ADDRESS);
    const connection = setSourceEnabled(db, account.id, true);
    const options = {
      accountId: account.id,
      generation: connection.generation,
      client: fakeClient(LOCAL_CONTACTS_CARDS),
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    const first = await runAppleContactsSource(db, options);
    expect(first.contactsSeen).toBe(5);
    expect(db.prepare('SELECT count(*) AS n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
    expect(db.prepare('SELECT count(*) AS n FROM contacts').get()).toEqual({ n: 1 });
    expect(
      db
        .prepare("SELECT count(*) AS n FROM apple_contacts_card_identifiers WHERE normalized_value='+16175550100'")
        .get(),
    ).toEqual({ n: 2 });
    const before = db.prepare("SELECT id,revision FROM source_records WHERE native_key='FIXTURE-ANNA'").get();
    await runAppleContactsSource(db, options);
    expect(db.prepare("SELECT id,revision FROM source_records WHERE native_key='FIXTURE-ANNA'").get()).toMatchObject({
      id: (before as { id: string }).id,
    });
    expect(db.prepare('SELECT count(*) AS n FROM contacts').get()).toEqual({ n: 1 });
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

// Value: protects=the user's iCloud contact groups, which the removed local reader imported; fails_when=the iCloud run
// ignores the groups of `co/startup`, or removes a held group on absence or on an unknown form; why_new=parity with
// the local path (9275fb91), 2026-12-08; seam=runAppleContactsSource
it('publishes the iCloud contact groups and removes a group only when the change set names it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-groups-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', ADDRESS);
    const connection = setSourceEnabled(db, account.id, true);
    const tokens = { syncToken: 's1', prefToken: 'p1' };
    let groups: IcloudContactGroup[] | undefined = [
      { id: 'g-family', name: 'Family', memberIds: ['FIXTURE-SAM', 'FIXTURE-JO'] },
      { id: 'g-work', name: 'Work', memberIds: ['FIXTURE-ANNA', 'not-a-card'] },
    ];
    let removedGroups: string[] = [];
    const client: IcloudContactsReads = {
      account: async () => ADDRESS,
      cards: async () => ({
        cards: [...LOCAL_CONTACTS_CARDS],
        listed: LOCAL_CONTACTS_CARDS.length,
        ...tokens,
        ...(groups ? { groups } : {}),
      }),
      removedSince: async () => ({ removed: [], removedGroups, ...tokens }),
    };
    const options = {
      accountId: account.id,
      generation: connection.generation,
      client,
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    const held = () => db.prepare('SELECT native_group_id,name FROM contact_imported_groups ORDER BY 1').all();
    const members = () =>
      db.prepare('SELECT native_group_id,native_contact_key FROM contact_imported_group_members ORDER BY 1,2').all();
    const complete = () =>
      db.prepare('SELECT complete FROM contact_imported_group_state WHERE account_id=?').pluck().get(account.id);
    await runAppleContactsSource(db, options);
    expect(held()).toEqual([
      { native_group_id: 'g-family', name: 'Family' },
      { native_group_id: 'g-work', name: 'Work' },
    ]);
    expect(members()).toEqual([
      { native_group_id: 'g-family', native_contact_key: 'FIXTURE-JO' },
      { native_group_id: 'g-family', native_contact_key: 'FIXTURE-SAM' },
      { native_group_id: 'g-work', native_contact_key: 'FIXTURE-ANNA' },
      { native_group_id: 'g-work', native_contact_key: 'not-a-card' },
    ]);
    expect(complete()).toBe(1);
    // A group that the read does not list stays: absence is no removal, as for cards. A rename and a member change
    // of a listed group are taken.
    groups = [{ id: 'g-family', name: 'Family and friends', memberIds: ['FIXTURE-SAM'] }];
    await runAppleContactsSource(db, options);
    expect(held()).toEqual([
      { native_group_id: 'g-family', name: 'Family and friends' },
      { native_group_id: 'g-work', name: 'Work' },
    ]);
    expect(members()).toEqual([
      { native_group_id: 'g-family', native_contact_key: 'FIXTURE-SAM' },
      { native_group_id: 'g-work', native_contact_key: 'FIXTURE-ANNA' },
      { native_group_id: 'g-work', native_contact_key: 'not-a-card' },
    ]);
    // The change set names the group deleted: it goes.
    removedGroups = ['g-work'];
    await runAppleContactsSource(db, options);
    expect(held()).toEqual([{ native_group_id: 'g-family', name: 'Family and friends' }]);
    // A read with no group list publishes nothing: held groups and coverage stay.
    removedGroups = ['g-family'];
    groups = undefined;
    await runAppleContactsSource(db, options);
    expect(held()).toEqual([{ native_group_id: 'g-family', name: 'Family and friends' }]);
    expect(complete()).toBe(1);
    // A malformed group (a member twice) lowers the coverage and keeps the held facts, as the local path did.
    removedGroups = [];
    groups = [{ id: 'g-new', name: 'New', memberIds: ['FIXTURE-SAM', 'FIXTURE-SAM'] }];
    await runAppleContactsSource(db, options);
    expect(held()).toEqual([{ native_group_id: 'g-family', name: 'Family and friends' }]);
    expect(complete()).toBe(0);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

it('reads through a fake client of the acquisition seam for 1 run (add-browser-session-sources task 11.1)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-seam-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', ADDRESS);
    const connection = setSourceEnabled(db, account.id, true);
    const card = rawContactOf({ contactId: 'c1', firstName: 'Ada', emailAddresses: [{ field: 'ada@example.com' }] });
    const result = await runAppleContactsSource(db, {
      accountId: account.id,
      generation: connection.generation,
      client: fakeClient([card]),
      phoneRegion: 'US',
      signal: new AbortController().signal,
    });
    expect(result.contactsSeen).toBe(1);
    expect(db.prepare('SELECT native_key FROM apple_contacts_cards').pluck().all()).toEqual(['c1']);
  } finally {
    db.close();
  }
});
