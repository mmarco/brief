/**
 * iCloud Contacts through the browser client (add-browser-session-sources task 11.2): the client on the fixture iCloud
 * app, and the Contacts driver's card read, its change-set removals and its refusal of a short read.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { activateAccount } from '../../../db/source/sourceRepositoryHelpers';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import { createIcloudSessionFixture } from '../../../shared/node/browser-session/testing/icloudFixture';
import { runAppleContactsSource } from '../../../main/appleContactsSourceDriver';
import { createIcloudContactsBrowserClient, ICLOUD_CONTACTS_CALLS, rawContactOf } from './client';
import { createIcloudContactsWebFixture, type IcloudContactsWebFixture } from './__fixtures__/contactsWeb';

const ME = 'ada@icloud.example';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let web: IcloudContactsWebFixture;
let signedIn: string | null;
let page: Page;
let dir: string;
let db: Db;

beforeAll(async () => {
  const session = createIcloudSessionFixture({ account: () => signedIn });
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: async (request) => (await session.route(request)) ?? web.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-icloud-contacts-'));
  chromium = await startTestChromium({ profileDir });
  browser = await attachBrowser(chromium.endpoint);
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await chromium?.stop();
  await server?.close();
  rmSync(profileDir, { recursive: true, force: true });
});

beforeEach(async () => {
  signedIn = ME;
  web = createIcloudContactsWebFixture();
  for (let i = 1; i <= 250; i++)
    web.put({
      contactId: `card-${String(i).padStart(3, '0')}`,
      firstName: `Given${i}`,
      lastName: 'Family',
      emailAddresses: [{ field: `p${i}@example.com`, label: 'WORK' }],
      phones: [{ field: '+1 555 0100', label: 'MOBILE' }],
    });
  page = (await browser.newPage()).page;
  dir = mkdtempSync(join(tmpdir(), 'brief-icloud-contacts-db-'));
  db = open(join(dir, 'brief.db'));
  return async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

const account = () => activateAccount(db, 'apple-contacts', ME, ME, 'contacts-cleanup-pending');
const run = (a = account()) =>
  runAppleContactsSource(db, {
    accountId: a.account.id,
    generation: a.connection.generation,
    client: createIcloudContactsBrowserClient(page, {
      origins: server.origins('apple'),
      pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
      signal: new AbortController().signal,
      account: ME,
    }),
    phoneRegion: 'US',
    signal: new AbortController().signal,
  });
const live = () =>
  (
    db.prepare("SELECT count(*) n FROM source_records WHERE kind='apple-contacts' AND state='live'").get() as {
      n: number;
    }
  ).n;

describe('iCloud Contacts browser client', () => {
  it('reads every card in pages and makes only its read calls', async () => {
    const result = await run();
    expect(result.contactsSeen).toBe(250);
    expect(live()).toBe(250);
    const stored = db
      .prepare("SELECT payload_json FROM apple_contacts_cards WHERE native_key='card-001'")
      .pluck()
      .get() as string;
    expect(JSON.parse(stored)).toMatchObject({
      displayName: 'Given1 Family',
      identifiers: [
        { kind: 'email', label: 'work', value: 'p1@example.com' },
        { kind: 'phone', label: 'mobile' },
      ],
    });
    for (const call of web.calls()) expect(ICLOUD_CONTACTS_CALLS).toContain(call);
  });

  it('removes a card only on the change set, and a card absent from a read stays', async () => {
    const a = account();
    await run(a);
    web.remove('card-001');
    await run(a);
    expect(live()).toBe(249);
    // A short read is refused, and nothing is removed for it.
    web.shortRead(10);
    await expect(run(a)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
    expect(live()).toBe(249);
  });

  it('imports the contact groups with their members, and removes a group only on the change set', async () => {
    web.putGroup({ groupId: 'g-family', name: 'Family', contactIds: ['card-001', 'card-002'] });
    web.putGroup({ groupId: 'g-work', name: 'Work', contactIds: ['card-003', 'no-such-card'] });
    const a = account();
    await run(a);
    const groups = () =>
      db
        .prepare(
          `SELECT g.native_group_id id,g.name,count(m.native_contact_key) members FROM contact_imported_groups g
          LEFT JOIN contact_imported_group_members m USING(account_id,native_group_id) GROUP BY 1,2 ORDER BY 1`,
        )
        .all();
    expect(groups()).toEqual([
      { id: 'g-family', name: 'Family', members: 2 },
      { id: 'g-work', name: 'Work', members: 2 },
    ]);
    web.removeGroup('g-work');
    await run(a);
    expect(groups()).toEqual([{ id: 'g-family', name: 'Family', members: 2 }]);
    for (const call of web.calls()) expect(ICLOUD_CONTACTS_CALLS).toContain(call);
  });

  it('refuses another signed-in Apple Account as a lost session', async () => {
    signedIn = 'other@icloud.example';
    await expect(run()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    expect(live()).toBe(0);
  });

  it('maps the labels and the fields of an iCloud card to a Contacts card', () => {
    const raw = rawContactOf({
      contactId: 'c1',
      firstName: 'Ada',
      companyName: 'Example Co',
      birthday: '1990-05-01',
      streetAddresses: [{ label: 'HOME', field: { street: '1 Main St', city: 'Town', postalCode: '00001' } }],
      IMs: [{ field: { IMService: 'Skype', userName: 'ada' } }],
      phones: [
        { field: '1', label: '_$!<Mobile>!$_' },
        { field: '2', label: 'Boat' },
      ],
    });
    expect(raw).toMatchObject({
      givenName: 'Ada',
      organizationName: 'Example Co',
      birthday: '1990-05-01',
      postalAddresses: ['1 Main St\nTown 00001'],
      instantMessageAddresses: [{ label: null, service: 'Skype', username: 'ada' }],
      phoneNumbers: [
        { label: 'mobile', value: '1' },
        { label: 'Boat', value: '2' },
      ],
    });
  });
});
