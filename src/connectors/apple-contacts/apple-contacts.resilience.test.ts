/**
 * Apple Contacts in the item resilience suite (make-source-imports-resilient 12.2, D13). The real driver
 * (`runAppleContactsSource`), the real connector and the browser client read the fixture iCloud Contacts service in a
 * test Chromium, and the real ingestion commits to a database in memory.
 *
 * The address book has 5 cards. The item faults touch the third card. Apple Contacts has no container: the import
 * reads 1 list of the cards of the address book.
 *
 * - `bad-item` and `item-returns`: the card pages give the card with an IM entry that has no user name.
 * - `dead-item`: `co/startup` lists the card id, and the card pages never give the card. The sync token does not change.
 * - `bad-page`: the card pages answer in another form.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateAccount } from '../../db/source/sourceRepositoryHelpers';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
import { createIcloudSessionFixture } from '../../shared/node/browser-session/testing/icloudFixture';
import {
  browserAccountStopped,
  connectBrowserAccount,
  resilienceRun,
  useBrowserFixture,
} from '../../index/testing/browserResilienceHarness';
import {
  sourceItemResilienceSuite,
  type ResilienceClock,
  type ResilienceSetup,
} from '../../index/testing/sourceItemResilience';
import { runAppleContactsSource } from '../../main/appleContactsSourceDriver';
import { createIcloudContactsBrowserClient } from './browser/client';
import {
  createIcloudContactsWebFixture,
  type IcloudContactsCardFault,
  type IcloudContactsWebFixture,
} from './browser/__fixtures__/contactsWeb';

const ME = 'ada@icloud.example';
/** The card that the item faults touch. */
const FAULTY = 'card-3';

const browser = useBrowserFixture();

/** 1 Apple Contacts account on the fixture pages, with the faults of `o`. */
async function contactsSetup(
  clock: ResilienceClock,
  o: { faults?: ReadonlyArray<readonly [string, IcloudContactsCardFault]>; malformed?: boolean } = {},
): Promise<ResilienceSetup & { web: IcloudContactsWebFixture }> {
  const web = createIcloudContactsWebFixture();
  for (const n of [1, 2, 3, 4, 5])
    web.put({
      contactId: `card-${n}`,
      firstName: `Given${n}`,
      lastName: 'Family',
      emailAddresses: [{ field: `p${n}@example.com`, label: 'WORK' }],
    });
  for (const [id, fault] of o.faults ?? []) web.setCardFault(id, fault);
  if (o.malformed) web.setMalformedCards(true);
  const session = createIcloudSessionFixture({ account: () => ME });
  browser.serve(async (request) => (await session.route(request)) ?? web.route(request));
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateAccount(db, 'apple-contacts', ME, ME, 'contacts-cleanup-pending');
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'apple-contacts' as const, accountId: account.account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    web,
    db,
    accountId: account.account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runAppleContactsSource(db, {
            accountId: account.account.id,
            generation: account.connection.generation,
            client: createIcloudContactsBrowserClient(page, {
              origins: browser.origins('apple'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: ME,
            }),
            phoneRegion: 'US',
            signal,
            now: clock.now,
          }),
        browserAccount,
      ),
    heal: () => web.heal(),
    // A held card gets another form: the next full read of the cards reads it again.
    refreshFails: () => {
      web.setCardFault(FAULTY, 'im-no-user');
      return FAULTY;
    },
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // The item faults lose 1 of 5 cards.
    expected: { stored: 4, kind: 'contact' },
  };
}

sourceItemResilienceSuite({
  source: 'apple-contacts',
  containers: { none: 'an address book has no parts' },
  optional: {
    // The card never gets its form back: the next full read sets it aside again.
    'item-still-fails': { setup: (clock) => contactsSetup(clock, { faults: [[FAULTY, 'im-no-user']] }) },
    'held-refresh-fails': {
      setup: async (clock) => ({ ...(await contactsSetup(clock)), expected: { stored: 5, kind: 'contact' } }),
    },
  },
  async setup(fault, clock) {
    switch (fault) {
      case 'bad-item':
      case 'item-returns':
        return contactsSetup(clock, { faults: [[FAULTY, 'im-no-user']] });
      case 'dead-item':
        return contactsSetup(clock, { faults: [[FAULTY, 'never-served']] });
      case 'bad-page':
        return { ...(await contactsSetup(clock, { malformed: true })), expected: { stored: 0, kind: 'contact' } };
      case 'dead-container':
        throw new Error('Apple Contacts has no container');
    }
  },
});

describe('Apple Contacts item faults (make-source-imports-resilient 12.2)', () => {
  const start = Date.UTC(2026, 0, 1);
  const asides = (s: ResilienceSetup): Array<{ key: string; code: string }> =>
    s.db
      .prepare('SELECT item_key key, reason_code code FROM source_set_aside_items WHERE account_id=? ORDER BY 1')
      .all(s.accountId) as Array<{ key: string; code: string }>;
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;

  it('sets aside 1 card of another form with its id, and stores the others', async () => {
    const s = await contactsSetup({ now: () => start }, { faults: [[FAULTY, 'im-no-user']] });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([{ key: FAULTY, code: 'apple-contacts-card-unreadable' }]);
      expect(stored(s)).toBe(4);
    } finally {
      s.close?.();
    }
  });

  it('sets aside 1 card that iCloud lists and never gives while the sync token stays, and reads it later', async () => {
    let time = start;
    const s = await contactsSetup({ now: () => time }, { faults: [[FAULTY, 'never-served']] });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([{ key: FAULTY, code: 'apple-contacts-card-missing' }]);
      expect(stored(s)).toBe(4);
      // The next full read of the cards is the retry: the card is stored, and it leaves the list.
      time += 86_400_001;
      s.web.heal();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([]);
      expect(stored(s)).toBe(5);
    } finally {
      s.close?.();
    }
  });

  it('takes a due card that the address book no longer lists off the list, and changes nothing', async () => {
    let time = start;
    const s = await contactsSetup({ now: () => time }, { faults: [[FAULTY, 'im-no-user']] });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toHaveLength(1);
      time += 86_400_001;
      s.web.remove(FAULTY);
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(asides(s)).toEqual([]);
      expect(stored(s)).toBe(4);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most cards of a read have another form, and sets none aside', async () => {
    const s = await contactsSetup(
      { now: () => start },
      { faults: [1, 2, 3, 4].map((n) => [`card-${n}`, 'im-no-user'] as const) },
    );
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(asides(s)).toEqual([]);
      expect(stored(s)).toBe(0);
    } finally {
      s.close?.();
    }
  });
});
