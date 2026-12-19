/**
 * Google Contacts in the item resilience suite (make-source-imports-resilient 6.2, D13). The real driver
 * (`runGoogleContactsSource`), the real connector and the browser client read the fixture Contacts web app in a test
 * Chromium, and the real ingestion commits to a database in memory.
 *
 * The address book has 5 contacts, and 1 list page holds 2 of them, so a read takes 3 pages. The item faults touch the
 * third contact. Google Contacts has no container: the import reads 1 list of the saved contacts.
 *
 * The app gives every contact in its list answer, so no contact is read on its own. The `dead-item` fault is therefore
 * a contact entry that has no id at all: Brief cannot read it again by id, and sets it aside under a `page:` key.
 */
import { describe, expect, it } from 'vitest';
import { open } from '../../db';
import { activateGoogleContacts } from '../../db/google/googleContactsAccounts';
import { sourceCheckpoint } from '../../db/source/sourceSync';
import { systemClock } from '../../shared/node/browser-session/clock';
import { createPacer } from '../../shared/node/browser-session/pacing';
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
import { runGoogleContactsSource } from '../../main/googleContactsSourceDriver';
import { createGoogleContactsBrowserClient } from './browser/client';
import {
  createContactsWebFixture,
  type ContactsWebFixture,
  type ContactsWebPersonFault,
} from './browser/__fixtures__/contactsWeb';
import { GOOGLE_CONTACTS_STREAM, parseGoogleContactsCheckpoint } from './source-connector';

const EMAIL = 'fixture-user@gmail.com';
/** The contact that the item faults touch: the first of the second list page. */
const FAULTY = 'people/c1003';

const browser = useBrowserFixture();

const card = (n: number) => ({
  resourceName: `people/c${1000 + n}`,
  names: [{ displayName: `Contact ${n}`, givenName: `Contact ${n}` }],
  metadata: { sources: [{ type: 'CONTACT' }] },
});

/**
 * 1 Google Contacts account on the fixture pages. `fault` gives the third contact a fault; `listFrom` makes the list
 * answer in another form from that page on.
 */
async function contactsSetup(
  clock: ResilienceClock,
  o: { fault?: ContactsWebPersonFault; listFrom?: number } = {},
): Promise<ResilienceSetup & { fixture: ContactsWebFixture }> {
  const fixture = createContactsWebFixture({
    accounts: () => [{ email: EMAIL }],
    cards: () => [1, 2, 3, 4, 5].map(card),
  });
  fixture.setPageSize(2);
  if (o.fault) fixture.setPersonFault(FAULTY, o.fault);
  if (o.listFrom !== undefined) fixture.setMalformed('people', { fromPage: o.listFrom });
  browser.serve(fixture.route);
  const page = await browser.newPage();
  const db = open(':memory:');
  const account = activateGoogleContacts(db, EMAIL);
  const signal = new AbortController().signal;
  const browserAccount = { db, source: 'google-contacts' as const, accountId: account.id, now: clock.now };
  connectBrowserAccount(browserAccount);
  return {
    fixture,
    db,
    accountId: account.id,
    accountStopped: () => browserAccountStopped(browserAccount),
    run: () =>
      resilienceRun(
        () =>
          runGoogleContactsSource(
            db,
            createGoogleContactsBrowserClient(page, {
              origins: browser.origins('google'),
              pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
              signal,
              account: EMAIL,
              now: clock.now,
            }),
            account,
            { signal, phoneRegion: 'US', now: clock.now },
          ),
        browserAccount,
      ),
    heal: () => fixture.heal(),
    close: () => {
      db.close();
      void page.close().catch(() => undefined);
    },
    // The item faults lose 1 of 5 contacts.
    expected: { stored: 4, kind: 'contact' },
  };
}

sourceItemResilienceSuite({
  source: 'google-contacts',
  containers: { none: 'an address book has no parts' },
  optional: {
    // The contact's id keeps its other form: the next full read of the list sets it aside again.
    'item-still-fails': { setup: (clock) => contactsSetup(clock, { fault: 'id-form' }) },
    'held-refresh-fails': {
      async setup(clock) {
        const s = await contactsSetup(clock);
        return {
          ...s,
          // Each run reads the whole list again: a held contact whose entry now has another form is read again.
          refreshFails: () => {
            s.fixture.setPersonFault('people/c1001', 'id-form');
            return 'people/c1001';
          },
          expected: { ...s.expected, stored: 5 },
        };
      },
    },
  },
  async setup(fault, clock) {
    switch (fault) {
      case 'bad-item':
      case 'item-returns':
        return contactsSetup(clock, { fault: 'id-form' });
      case 'dead-item':
        return contactsSetup(clock, { fault: 'no-id' });
      case 'bad-page':
        // The first page commits; the second answers in another form.
        return { ...(await contactsSetup(clock, { listFrom: 1 })), expected: { stored: 2, kind: 'contact' } };
      case 'dead-container':
        throw new Error('Google Contacts has no container');
    }
  },
});

describe('Google Contacts item faults (make-source-imports-resilient 6.2)', () => {
  const clock: ResilienceClock = { now: () => Date.UTC(2026, 0, 1) };
  const codes = (s: ResilienceSetup): string[] =>
    s.db
      .prepare('SELECT reason_code FROM source_set_aside_items WHERE account_id=? ORDER BY item_key')
      .pluck()
      .all(s.accountId) as string[];
  const stored = (s: ResilienceSetup): number =>
    s.db
      .prepare("SELECT count(*) FROM source_records WHERE account_id=? AND state='live'")
      .pluck()
      .get(s.accountId) as number;

  it('sets aside 1 contact whose id has another form, and stores the others', async () => {
    const s = await contactsSetup(clock, { fault: 'id-form' });
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(codes(s)).toEqual(['google-contacts-contact-unreadable']);
      expect(stored(s)).toBe(4);
    } finally {
      s.close?.();
    }
  });

  it('skips 1 label with an empty name, imports the other labels, and sets nothing aside', async () => {
    const s = await contactsSetup(clock);
    s.fixture.setGroups(EMAIL, [
      { resourceName: 'contactGroups/a', name: 'Friends', groupType: 'USER_CONTACT_GROUP', memberCount: 0 },
      { resourceName: 'contactGroups/b', name: '', groupType: 'USER_CONTACT_GROUP', memberCount: 0 },
    ]);
    try {
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(codes(s)).toEqual([]);
      expect(stored(s)).toBe(5);
      const labels = s.db
        .prepare('SELECT native_group_id FROM contact_imported_groups WHERE account_id=? ORDER BY 1')
        .pluck()
        .all(s.accountId);
      expect(labels).toEqual(['contactGroups/a']);
    } finally {
      s.close?.();
    }
  });

  it('keeps the pages before a page that answers 503 for ever, and the next run goes on from there', async () => {
    const s = await contactsSetup(clock);
    s.fixture.setPageFault(1);
    try {
      // A page that fails for ever is a failure of the source: the run ends, and nothing is set aside.
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'google-contacts-unavailable' });
      expect(codes(s)).toEqual([]);
      expect(stored(s)).toBe(2);
      const cp = parseGoogleContactsCheckpoint(sourceCheckpoint(s.db, s.accountId, GOOGLE_CONTACTS_STREAM));
      expect(cp).toMatchObject({ complete: false, page: 'fixture-page:2' });
      // The first import does not start again from zero: a change to a contact of the first page is not read before
      // the list is complete.
      s.fixture.put(EMAIL, { ...card(1), names: [{ displayName: 'Renamed' }] });
      s.fixture.heal();
      expect(await s.run()).toEqual({ state: 'completed' });
      expect(stored(s)).toBe(5);
      const names = s.db
        .prepare('SELECT display_name FROM google_contacts_cards WHERE account_id=? AND native_key=?')
        .pluck()
        .all(s.accountId, 'people/c1001');
      expect(names).toEqual(['Contact 1']);
    } finally {
      s.close?.();
    }
  });

  it('stops the source when most contacts of a run have another form, and sets none aside', async () => {
    const s = await contactsSetup(clock);
    // 1 page holds all 5 contacts, so the page that shows the change is the first.
    s.fixture.setPageSize(10);
    for (const n of [1, 2, 3, 4]) s.fixture.setPersonFault(`people/c${1000 + n}`, 'id-form');
    try {
      expect(await s.run()).toEqual({ state: 'failed', errorCode: 'source-needs-update' });
      expect(codes(s)).toEqual([]);
    } finally {
      s.close?.();
    }
  });
});
