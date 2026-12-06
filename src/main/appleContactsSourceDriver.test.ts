import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../db';
import { ensureSourceAccount, setSourceEnabled } from '../db/source/sourceAccounts';
import { createContactsFixture } from '../connectors/apple-contacts/test-fixtures';
import { APPLE_CONTACTS_FIXTURE_ACCOUNT, runAppleContactsSource } from './appleContactsSourceDriver';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it('replaces complete native groups and retains prior members after an incomplete read', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-groups-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const fixture = createContactsFixture();
    let complete = true;
    let malformed = false;
    const native = {
      ...fixture,
      fetchBoundedSnapshot: async (cards: number, bytes: number) => ({
        ...(await fixture.fetchBoundedSnapshot(cards, bytes)),
        groupsComplete: complete,
        groups: complete
          ? [
              {
                nativeId: malformed ? '' : 'group-one',
                name: 'Family',
                memberNativeIds: ['FIXTURE-ANNA', 'not-yet-projected'],
              },
              { nativeId: 'group-two', name: 'Family', memberNativeIds: [] },
            ]
          : [],
      }),
    };
    const options = {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native,
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    await runAppleContactsSource(db, options);
    expect(
      db.prepare('SELECT native_group_id,name FROM contact_imported_groups ORDER BY native_group_id').all(),
    ).toEqual([
      { native_group_id: 'group-one', name: 'Family' },
      { native_group_id: 'group-two', name: 'Family' },
    ]);
    expect(
      db.prepare('SELECT native_contact_key FROM contact_imported_group_members ORDER BY native_contact_key').all(),
    ).toEqual([{ native_contact_key: 'FIXTURE-ANNA' }, { native_contact_key: 'not-yet-projected' }]);
    malformed = true;
    await runAppleContactsSource(db, options);
    expect(db.prepare('SELECT complete FROM contact_imported_group_state WHERE account_id=?').get(account.id)).toEqual({
      complete: 0,
    });
    expect(db.prepare('SELECT count(*) AS n FROM contact_imported_group_members').get()).toEqual({ n: 2 });
    malformed = false;
    complete = false;
    await runAppleContactsSource(db, options);
    expect(db.prepare('SELECT complete FROM contact_imported_group_state WHERE account_id=?').get(account.id)).toEqual({
      complete: 0,
    });
    expect(db.prepare('SELECT count(*) AS n FROM contact_imported_group_members').get()).toEqual({ n: 2 });
    expect(db.prepare('SELECT count(*) AS n FROM contact_imported_groups').get()).toEqual({ n: 2 });
  } finally {
    db.close();
  }
});

it('does not publish group facts after interruption at the final card acknowledgement', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-groups-abort-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const fixture = createContactsFixture();
    const controller = new AbortController();
    const native = {
      ...fixture,
      fetchBoundedSnapshot: async (cards: number, bytes: number) => ({
        ...(await fixture.fetchBoundedSnapshot(cards, bytes)),
        groupsComplete: true,
        groups: [{ nativeId: 'late-group', name: 'Late', memberNativeIds: ['FIXTURE-ANNA'] }],
      }),
    };
    await expect(
      runAppleContactsSource(db, {
        accountId: account.id,
        generation: connection.generation,
        fixture: true,
        native,
        phoneRegion: 'US',
        signal: controller.signal,
        afterAccept: async (envelope) => {
          if (envelope.type === 'snapshot-complete') controller.abort();
        },
      }),
    ).rejects.toThrow();
    expect(db.prepare('SELECT count(*) AS n FROM contact_imported_groups').get()).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('publishes Apple cards without touching canonical Contacts and preserves shared phones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    db.prepare(
      "INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy Person',1,1)",
    ).run();
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const native = createContactsFixture();
    const options = {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native,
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

it('rejects a disabled or wrong-store account before acquisition', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const native = createContactsFixture();
    await expect(
      runAppleContactsSource(db, {
        accountId: account.id,
        generation: 0,
        fixture: true,
        native,
        phoneRegion: 'US',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('disabled-account');
    const connection = setSourceEnabled(db, account.id, true);
    await expect(
      runAppleContactsSource(db, {
        accountId: account.id,
        generation: connection.generation,
        fixture: false,
        native,
        phoneRegion: 'US',
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('contacts-store-mismatch');
  } finally {
    db.close();
  }
});

it('reconciles only missing Apple source cards after a verified complete snapshot', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    db.prepare("INSERT INTO contacts(id,display_name,created_at,updated_at) VALUES('legacy','Legacy',1,1)").run();
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const native = createContactsFixture();
    const full = await native.fetchBoundedSnapshot(20_000, 64 * 1024 * 1024);
    let complete = true;
    let changed = false;
    const override = {
      ...native,
      fetchBoundedSnapshot: async () => ({
        ...full,
        changed,
        cards: complete ? full.cards : full.cards.filter((c) => c.identifier !== 'FIXTURE-JO'),
      }),
    };
    const options = {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native: override,
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    await runAppleContactsSource(db, options);
    expect(db.prepare("SELECT state FROM source_records WHERE native_key='FIXTURE-JO'").get()).toEqual({
      state: 'live',
    });
    complete = false;
    changed = true;
    await expect(runAppleContactsSource(db, options)).rejects.toThrow('contacts-authorization-incomplete');
    expect(db.prepare("SELECT state FROM source_records WHERE native_key='FIXTURE-JO'").get()).toEqual({
      state: 'live',
    });
    changed = false;
    await runAppleContactsSource(db, options);
    expect(db.prepare("SELECT state FROM source_records WHERE native_key='FIXTURE-JO'").get()).toEqual({
      state: 'deleted',
    });
    // The missing card is retained as Deleted at source, and only its current contribution is withdrawn.
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM apple_contacts_cards k JOIN source_records r ON r.id=k.record_id AND r.state='live'",
        )
        .get(),
    ).toEqual({ n: 4 });
    expect(db.prepare('SELECT count(*) n FROM contacts').get()).toEqual({ n: 1 });
    complete = true;
    await runAppleContactsSource(db, options);
    expect(db.prepare("SELECT state FROM source_records WHERE native_key='FIXTURE-JO'").get()).toEqual({
      state: 'live',
    });
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
  } finally {
    db.close();
  }
});

it('keeps shared cards separate regardless of page order and gives a replacement key new identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const native = createContactsFixture();
    const full = await native.fetchBoundedSnapshot(20_000, 64 * 1024 * 1024);
    let cards = full.cards;
    const options = {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native: { ...native, fetchBoundedSnapshot: async () => ({ ...full, cards }) },
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    await runAppleContactsSource(db, options);
    const old = db.prepare("SELECT id FROM source_records WHERE native_key='FIXTURE-JO'").get() as { id: string };
    cards = [...full.cards].reverse();
    await runAppleContactsSource(db, options);
    expect(db.prepare("SELECT id FROM source_records WHERE native_key='FIXTURE-JO'").get()).toEqual(old);
    expect(
      db.prepare("SELECT count(*) n FROM apple_contacts_card_identifiers WHERE normalized_value='+16175550100'").get(),
    ).toEqual({ n: 2 });
    cards = full.cards.map((c) => (c.identifier === 'FIXTURE-JO' ? { ...c, identifier: 'FIXTURE-JO-REPLACED' } : c));
    await runAppleContactsSource(db, options);
    const replacement = db.prepare("SELECT id FROM source_records WHERE native_key='FIXTURE-JO-REPLACED'").get() as {
      id: string;
    };
    expect(replacement.id).not.toBe(old.id);
    expect(db.prepare('SELECT state FROM source_records WHERE id=?').get(old.id)).toEqual({ state: 'deleted' });
    // The replaced key's card is retained as Deleted at source; the current cards are the five live ones.
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM apple_contacts_cards k JOIN source_records r ON r.id=k.record_id AND r.state='live'",
        )
        .get(),
    ).toEqual({ n: 5 });
    expect(
      db
        .prepare(
          "SELECT count(*) n FROM apple_contacts_card_identifiers i JOIN source_records r ON r.id=i.record_id AND r.state='live' WHERE i.normalized_value='+16175550100'",
        )
        .get(),
    ).toEqual({ n: 2 });
  } finally {
    db.close();
  }
});

it('rejects publication when a second connection disables the account after preparation', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const path = join(dir, 'brief.db');
  const db = open(path);
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    await expect(
      runAppleContactsSource(db, {
        accountId: account.id,
        generation: connection.generation,
        fixture: true,
        native: createContactsFixture(),
        phoneRegion: 'US',
        signal: new AbortController().signal,
        beforeAccept: async (envelope) => {
          if (envelope.type === 'snapshot-complete') {
            const second = open(path);
            try {
              setSourceEnabled(second, account.id, false);
            } finally {
              second.close();
            }
          }
        },
      }),
    ).rejects.toThrow();
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM source_records WHERE account_id=?').get(account.id)).toEqual({ n: 0 });
  } finally {
    db.close();
  }
});

it('keeps prior cards through permission denial and unavailable native read, then recovers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-contacts-source-'));
  dirs.push(dir);
  const db = open(join(dir, 'brief.db'));
  try {
    const account = ensureSourceAccount(db, 'apple-contacts', APPLE_CONTACTS_FIXTURE_ACCOUNT);
    const connection = setSourceEnabled(db, account.id, true);
    const fixture = createContactsFixture();
    const options = {
      accountId: account.id,
      generation: connection.generation,
      fixture: true,
      native: fixture,
      phoneRegion: 'US',
      signal: new AbortController().signal,
    };
    await runAppleContactsSource(db, options);
    const denied = { ...fixture, getAuthStatus: () => 'denied' as const };
    await expect(runAppleContactsSource(db, { ...options, native: denied })).rejects.toThrow('permission-denied');
    const unavailable = {
      ...fixture,
      fetchBoundedSnapshot: async () => {
        throw new Error('binding-unavailable');
      },
    };
    await expect(runAppleContactsSource(db, { ...options, native: unavailable })).rejects.toThrow(
      'contacts-unavailable',
    );
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
    await runAppleContactsSource(db, options);
    expect(db.prepare('SELECT count(*) n FROM apple_contacts_cards').get()).toEqual({ n: 5 });
  } finally {
    db.close();
  }
});
