/**
 * The iCloud Contacts run under the page budget of a scheduled check (make-source-imports-resilient 12.3). A scheduled
 * run commits at most `SCHEDULED_COMMITTED_PAGES` pages of 100 cards. The checkpoint keeps the read position with the
 * sync token of its read, so the next run goes on where the last one ended, and a changed sync token starts the read
 * again at the first card.
 */
import { runWithSourceReadTrace } from '../../../shared/node/sourceReadTrace';
import { afterEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../../../db';
import { ensureSourceAccount, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { sourceCheckpoint } from '../../../db/source/sourceSync';
import { SCHEDULED_COMMITTED_PAGES } from '../../../main/sourceWorkBudget';
import { runAppleContactsSource } from '../../../main/appleContactsSourceDriver';
import type { IcloudContactsReads } from '../source-client';
import { rawContactOf } from './client';
import { ICLOUD_CONTACTS_STREAM } from './connector';

const ADDRESS = 'ada@icloud.example';
const dbs: Db[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

/** An address book of `n` cards; `token()` is the sync token of each read, and `name(id)` the first name of a card. */
function book(
  n: number,
  o: { token(): string; name?(id: string): string; bad?: number; missing?: number },
): IcloudContactsReads & { reads: number } {
  const ids = Array.from({ length: n }, (_, i) => `card-${String(i + 1).padStart(4, '0')}`);
  const bad = Array.from({ length: o.bad ?? 0 }, (_, i) => `bad-${i + 1}`);
  const missing = Array.from({ length: o.missing ?? 0 }, (_, i) => `missing-${i + 1}`);
  const client = {
    reads: 0,
    account: async () => ADDRESS,
    cards: async () => {
      client.reads += 1;
      return {
        cards: ids.map((id) => rawContactOf({ contactId: id, firstName: o.name?.(id) ?? `Given ${id}` })),
        listed: ids.length + bad.length + missing.length,
        ...(bad.length ? { bad } : {}),
        ...(missing.length ? { missing } : {}),
        syncToken: o.token(),
        prefToken: 'p1',
        groups: [],
      };
    },
    removedSince: async (tokens: { syncToken: string; prefToken: string }) => ({ removed: [], ...tokens }),
  };
  return client;
}

function setup(client: IcloudContactsReads) {
  const db = open(':memory:');
  dbs.push(db);
  const account = ensureSourceAccount(db, 'apple-contacts', ADDRESS);
  const connection = setSourceEnabled(db, account.id, true);
  const run = () =>
    runAppleContactsSource(db, {
      accountId: account.id,
      generation: connection.generation,
      client,
      phoneRegion: 'US',
      signal: new AbortController().signal,
      maxCommittedPages: SCHEDULED_COMMITTED_PAGES,
    });
  const live = () =>
    db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(account.id) as number;
  const displayName = (id: string) =>
    (
      JSON.parse(
        db.prepare('SELECT payload_json FROM apple_contacts_cards WHERE native_key=?').pluck().get(id) as string,
      ) as { displayName: string }
    ).displayName;
  const checkpoint = () => sourceCheckpoint(db, account.id, ICLOUD_CONTACTS_STREAM);
  const asides = () =>
    db
      .prepare('SELECT reason_code FROM source_set_aside_items WHERE account_id=? ORDER BY item_key')
      .pluck()
      .all(account.id) as string[];
  return { db, run, live, displayName, checkpoint, asides };
}

describe('iCloud Contacts run under the page budget (make-source-imports-resilient 12.3)', () => {
  it('proves a complete card snapshot on retry after a short read', async () => {
    const client = book(2, { token: () => 's1' });
    const cards = client.cards;
    client.cards = async () => ({ ...(await cards()), listed: 3 });
    const t = setup(client);
    const reads = new Set<string>();
    await expect(runWithSourceReadTrace(reads, t.run)).rejects.toMatchObject({ where: 'icloud.contacts.cards' });
    expect(reads.has('icloud.contacts.cards')).toBe(false);
    client.cards = cards;
    await runWithSourceReadTrace(reads, t.run);
    expect(reads.has('icloud.contacts.cards')).toBe(true);
  });

  it('reaches the end of an address book of 3,000 cards in 2 scheduled runs', async () => {
    expect(SCHEDULED_COMMITTED_PAGES).toBe(25);
    const t = setup(book(3000, { token: () => 's1' }));
    const first = await t.run();
    expect(first.yielded).toBe(true);
    expect(t.live()).toBe(2500);
    // The checkpoint stays small: a position and a token, not a list.
    expect(JSON.stringify(t.checkpoint()).length).toBeLessThan(500);
    const second = await t.run();
    expect(second.yielded).toBe(false);
    expect(t.live()).toBe(3000);
    expect(t.checkpoint()).toMatchObject({ tokens: { syncToken: 's1', prefToken: 'p1' } });
    // The next run after the end reads the address book from its first card again.
    const third = await t.run();
    expect(third.yielded).toBe(true);
  });

  it('starts the read again at the first card when the sync token changed', async () => {
    let token = 's1';
    let renamed = false;
    const t = setup(
      book(3000, { token: () => token, name: (id) => (renamed && id === 'card-0001' ? 'Renamed' : `Given ${id}`) }),
    );
    expect((await t.run()).yielded).toBe(true);
    expect(t.displayName('card-0001')).toBe('Given card-0001');
    // The address book changed: the read starts again at card 1, so the change of card 1 is read.
    token = 's2';
    renamed = true;
    expect((await t.run()).yielded).toBe(true);
    expect(t.displayName('card-0001')).toBe('Renamed');
    expect(t.live()).toBe(2500);
    // The same token again: the read goes on where the last run ended.
    expect((await t.run()).yielded).toBe(false);
    expect(t.live()).toBe(3000);
  });
});

describe('iCloud Contacts cards that iCloud does not give (make-source-imports-resilient review M1, S2)', () => {
  // Value: protects=a few odd cards of a large address book do not stop the Apple Account; fails_when=the tally counts
  // only the odd cards; why_new=review M1; seam=IcloudContactsSourceConnector
  it('keeps the account going when 4 of 50 cards have another form', async () => {
    const t = setup(book(46, { token: () => 's1', bad: 4 }));
    expect((await t.run()).yielded).toBe(false);
    expect(t.live()).toBe(46);
    expect(t.asides()).toEqual(Array(4).fill('apple-contacts-card-unreadable'));
  });

  // Value: protects=a changed card read stops the account, and is not set aside card by card for ever; fails_when=a
  // listed card that iCloud does not give counts for no rule, so a read that gives almost no card reads as connected;
  // why_new=review S2; seam=IcloudContactsSourceConnector
  it('sets aside a few listed cards that iCloud does not give, and stops the account when most are not given', async () => {
    const few = setup(book(46, { token: () => 's1', missing: 4 }));
    expect((await few.run()).yielded).toBe(false);
    expect(few.asides()).toEqual(Array(4).fill('apple-contacts-card-missing'));
    const most = setup(book(2, { token: () => 's1', missing: 4 }));
    await expect(most.run()).rejects.toMatchObject({ name: 'BrowserNeedsUpdateError' });
    expect(most.asides()).toEqual([]);
    expect(most.live()).toBe(0);
  });
});
