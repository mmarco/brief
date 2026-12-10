/**
 * Google Contacts through the browser client (add-browser-session-sources task 6.2): the client on the fixture
 * Contacts web app, and the existing driver's paging, crash resume and explicit deletion through it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db';
import { activateGoogleContacts } from '../../../db/google/googleContactsAccounts';
import { sourceCheckpoint } from '../../../db/source/sourceSync';
import { attachBrowser, type AttachedBrowser, type Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer } from '../../../shared/node/browser-session/pacing';
import { systemClock } from '../../../shared/node/browser-session/clock';
import { startTestChromium, type TestChromium } from '../../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../../shared/node/browser-session/testing/fixturePageServer';
import type { GoogleFixtureAccount } from '../../../shared/node/browser-session/testing/googleAppFixture';
import { runGoogleContactsSource } from '../../../main/googleContactsSourceDriver';
import { GoogleContactsError } from '../errors';
import { GOOGLE_CONTACTS_STREAM, parseGoogleContactsCheckpoint } from '../source-connector';
import { assertGoogleContactsReadCall, createGoogleContactsBrowserClient, isGoogleContactsReadCall } from './client';
import { createContactsWebFixture, type ContactsWebFixture } from './__fixtures__/contactsWeb';

const ME = 'me@example.com';
const card = (key: string) => ({
  resourceName: `people/c${key}`,
  names: [{ displayName: key }],
  metadata: { sources: [{ type: 'CONTACT' }] },
});

let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: ContactsWebFixture;
let accounts: GoogleFixtureAccount[];
let page: Page;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gcontacts-browser-'));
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
  accounts = [{ email: ME }];
  fixture = createContactsWebFixture({ accounts: () => accounts, cards: () => [card('1'), card('2')] });
  page = (await browser.newPage()).page;
  return async () => {
    await page.close().catch(() => undefined);
  };
});

function client(account = ME, o: { observeTimeoutMs?: number } = {}) {
  return createGoogleContactsBrowserClient(page, {
    origins: server.origins('google'),
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal: new AbortController().signal,
    account,
    ...o,
  });
}

const run = (db: Db, account: ReturnType<typeof activateGoogleContacts>, extra: object = {}) =>
  runGoogleContactsSource(db, client(), account, {
    signal: new AbortController().signal,
    phoneRegion: 'US',
    ...extra,
  });
const cards = (db: Db) => (db.prepare('SELECT count(*) n FROM google_contacts_cards').get() as { n: number }).n;
const live = (db: Db, accountId: string) =>
  (
    db.prepare("SELECT count(*) n FROM source_records WHERE account_id=? AND state='live'").get(accountId) as {
      n: number;
    }
  ).n;

describe('Google Contacts browser client (D5, D7, D14)', () => {
  it('reads the saved contacts and groups through the page, and nothing else', async () => {
    fixture.setGroups(ME, [
      {
        resourceName: 'contactGroups/a',
        name: 'Friends',
        groupType: 'USER_CONTACT_GROUP',
        memberCount: 1,
        metadata: { deleted: false },
      },
    ]);
    fixture.put(ME, {
      resourceName: 'people/c9',
      names: [{ displayName: 'Cy Doe', givenName: 'Cy', familyName: 'Doe', metadata: { primary: true } }],
      emailAddresses: [{ value: 'cy@example.org', type: 'work', formattedType: 'Work' }],
      phoneNumbers: [{ value: '(415) 555-0101', type: 'mobile', canonicalForm: '+14155550101' }],
      organizations: [{ name: 'Acme', title: 'Engineer' }],
      urls: [{ value: 'https://cy.example.org', type: 'homePage' }],
      memberships: [{ contactGroupMembership: { contactGroupId: 'a' } }],
    });
    const c = client();
    const people = await c.listConnections();
    expect(people.connections.map((p) => (p as { resourceName: string }).resourceName)).toEqual([
      'people/c1',
      'people/c2',
      'people/c9',
    ]);
    // The app gives no sync token: the read is a full one, with removals unverified.
    expect(people.nextSyncToken).toMatch(/^browser-full:/);
    expect(people.connections[2]).toMatchObject({
      etag: '%fixture-c9',
      names: [{ displayName: 'Cy Doe', givenName: 'Cy', familyName: 'Doe', metadata: { primary: true } }],
      emailAddresses: [{ value: 'cy@example.org', type: 'work', formattedType: 'Work' }],
      phoneNumbers: [{ value: '(415) 555-0101', type: 'mobile', canonicalForm: '+14155550101' }],
      organizations: [{ name: 'Acme', title: 'Engineer' }],
      urls: [{ value: 'https://cy.example.org', type: 'homePage' }],
      memberships: [{ contactGroupMembership: { contactGroupResourceName: 'contactGroups/a' } }],
      metadata: { sources: [{ type: 'CONTACT', id: '9', updateTime: '2023-11-14T22:13:20.000Z' }] },
    });
    expect((await c.readContactGroupsPage()).contactGroups.map((g) => g.resourceName)).toEqual(['contactGroups/a']);
    const posts = fixture.calls().filter((call) => call.startsWith('POST '));
    expect(posts.length).toBeGreaterThanOrEqual(2);
    for (const call of posts) expect(call).toBe('POST /u/0/_/ContactsUi/data/batchexecute');
    // Only the list rpc: Other Contacts, directory people and any write are other rpcs or paths.
    const batch = '/u/0/_/ContactsUi/data/batchexecute';
    expect(isGoogleContactsReadCall('POST', `${batch}?rpcids=YQqBqc`)).toBe(true);
    expect(isGoogleContactsReadCall('POST', '/_/ContactsUi/data/batchexecute?rpcids=YQqBqc')).toBe(true);
    expect(isGoogleContactsReadCall('GET', '/?authuser=me%40example.com')).toBe(true);
    expect(isGoogleContactsReadCall('GET', '/u/1/')).toBe(true);
    // The request as the page sends it: the app's own request keys, as the real app sends them (seen 2026-12-06).
    const sent = server.requests().filter((r) => r.app === 'contacts' && r.method === 'POST');
    expect(sent.length).toBeGreaterThanOrEqual(2);
    for (const r of sent) expect(isGoogleContactsReadCall(r.method, r.path), r.path).toBe(true);
    const appQuery =
      'source-path=%2Fu%2F0%2F&f.sid=-123&bl=boq_contactsuiserver_20261201.00_p0&hl=en&soc-app=527&soc-platform=1&soc-device=1&_reqid=4&rt=c';
    expect(isGoogleContactsReadCall('POST', `${batch}?rpcids=YQqBqc&${appQuery}`)).toBe(true);
    expect(() => assertGoogleContactsReadCall('POST', `${batch}?rpcids=YQqBqc&other=1`)).toThrow();
    expect(() => assertGoogleContactsReadCall('POST', `${batch}?${appQuery}`)).toThrow();
    expect(() => assertGoogleContactsReadCall('POST', batch)).toThrow();
    expect(() => assertGoogleContactsReadCall('POST', `${batch}?rpcids=OtherRpc`)).toThrow();
    expect(() => assertGoogleContactsReadCall('POST', `${batch}?rpcids=YQqBqc,OtherRpc`)).toThrow();
    expect(() => assertGoogleContactsReadCall('POST', '/u/0/i/other')).toThrow();
    expect(() => assertGoogleContactsReadCall('POST', '/u/0/i/update')).toThrow();
  });

  // Value: protects=the imported labels of an account: a label with no member count is read, and a page with no
  // label list stops with needs-update instead of a complete snapshot of 0 labels, which removes every imported
  // label; fails_when=1 label without a count, or a changed init data, reads as no labels; why_new=second review pass
  // 2026-12-07; seam=fixture pages
  it('reads a label with no member count, and stops with needs-update when the page has no label list', async () => {
    fixture.setGroups(ME, [
      { resourceName: 'contactGroups/a', name: 'A', memberCount: 3, groupType: 'USER_CONTACT_GROUP' },
      { resourceName: 'contactGroups/b', name: 'B', memberCount: null, groupType: 'USER_CONTACT_GROUP' },
    ]);
    const groups = (await client().readContactGroupsPage()).contactGroups;
    expect(groups.map((g) => [g.resourceName, g.memberCount ?? null])).toEqual([
      ['contactGroups/a', 3],
      ['contactGroups/b', null],
    ]);
    fixture.setGroups(ME, []);
    await expect(client().readContactGroupsPage()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
  });

  it('throws BrowserNeedsUpdateError for a malformed label list', async () => {
    fixture.setMalformed('groups');
    await expect(client().readContactGroupsPage()).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
  });

  it('throws BrowserSignInNeededError for a signed-out session or another account', async () => {
    accounts = [];
    await expect(client().listConnections()).rejects.toBeInstanceOf(BrowserSignInNeededError);
    accounts = [{ email: 'other@example.com' }];
    await expect(client().listConnections()).rejects.toBeInstanceOf(BrowserSignInNeededError);
  });

  it('restarts a full read as unverified when the last read had no sync token', async () => {
    const error = await client()
      .listConnections({ syncToken: 'browser-full:1700000000000' })
      .catch((e: unknown) => e);
    expect((error as GoogleContactsError).code).toBe('google-contacts-sync-expired');
  });
});

describe('Google Contacts driver through the browser client (task 6.2)', () => {
  it('pages, resumes after a crash without duplicates, and deletes nothing that is only absent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-gcontacts-browser-db-'));
    const db = open(join(dir, 'brief.db'));
    try {
      const account = activateGoogleContacts(db, ME);
      fixture.setPageSize(1);
      await expect(
        run(db, account, {
          afterAccept: async (envelope: { sequence: number }) => {
            if (envelope.sequence === 0) throw new Error('worker crashed after ack');
          },
        }),
      ).rejects.toThrow('worker crashed after ack');
      expect(cards(db)).toBe(1);
      expect(parseGoogleContactsCheckpoint(sourceCheckpoint(db, account.id, GOOGLE_CONTACTS_STREAM))?.page).toBe(
        'fixture-page:1',
      );
      await run(db, account);
      expect(cards(db)).toBe(2);
      expect(live(db, account.id)).toBe(2);
      // The provider removes card 1 and adds card 3. The app gives no tombstone: card 1 is only absent from the
      // full read, so it stays (removal coverage unverified).
      fixture.remove(ME, 'people/c1');
      fixture.put(ME, card('3'));
      await run(db, account);
      expect(live(db, account.id)).toBe(3);
      expect(cards(db)).toBe(3);
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('deletes nothing when the list is malformed', async () => {
    const db = open(':memory:');
    try {
      const account = activateGoogleContacts(db, ME);
      await run(db, account);
      fixture.setMalformed('people');
      await expect(run(db, account)).rejects.toBeInstanceOf(BrowserNeedsUpdateError);
      expect(live(db, account.id)).toBe(2);
      expect(cards(db)).toBe(2);
    } finally {
      db.close();
    }
  });
});
