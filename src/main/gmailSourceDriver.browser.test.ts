/**
 * runGmailSource with the Gmail browser client on fixture pages (add-browser-session-sources D5a): committed
 * checkpoints, a resume after a stop in the middle of a page, thread mutes, and no deletion on absence.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../db';
import { activateGmail } from '../db/gmail/gmailAccounts';
import { attachBrowser, type AttachedBrowser, type Page } from '../shared/node/browser-session/attach';
import { systemClock } from '../shared/node/browser-session/clock';
import { createPacer } from '../shared/node/browser-session/pacing';
import { startTestChromium, type TestChromium } from '../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../shared/node/browser-session/testing/fixturePageServer';
import { createGmailBrowserClient } from '../connectors/gmail/browser/client';
import {
  createGmailWebFixture,
  defaultGmailWebMailbox,
  type GmailWebFixture,
} from '../connectors/gmail/browser/__fixtures__/gmailWeb';
import { runGmailSource } from './gmailSourceDriver';

const EMAIL = 'fixture-user@gmail.com';
let server: FixturePageServer;
let chromium: TestChromium;
let browser: AttachedBrowser;
let profileDir: string;
let fixture: GmailWebFixture;
let page: Page;
let dir: string;
let db: Db;

beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-static-pages'), {
    route: (request) => fixture.route(request),
  });
  profileDir = mkdtempSync(join(tmpdir(), 'brief-gmail-driver-browser-'));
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
  // 7 messages in 6 threads, 2 threads to a list page: the walk takes several pages.
  const now = Date.now();
  const extra = defaultGmailWebMailbox(EMAIL, now)
    .slice(0, 3)
    .map((m, i) => ({
      ...m,
      id: `18c00000000001${i}0`,
      threadId: `18c00000000001${i}0`,
      internalDate: now - (200 + i) * 60_000,
    }));
  fixture = createGmailWebFixture({
    email: EMAIL,
    messages: [...defaultGmailWebMailbox(EMAIL, now), ...extra],
  });
  page = (await browser.newPage()).page;
  dir = mkdtempSync(join(tmpdir(), 'brief-gmail-driver-db-'));
  db = open(join(dir, 'fixture.db'));
  return async () => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
    await page.close().catch(() => undefined);
  };
});

function client(signal = new AbortController().signal) {
  return createGmailBrowserClient(page, {
    origins: server.origins('google'),
    pacer: createPacer({ delayMs: 0, maxBackoffMs: 0, clock: systemClock }),
    signal,
    account: EMAIL,
    // 2 threads to a list page, so the walk takes several pages.
    pageSize: 2,
  });
}

const count = (sql: string, ...args: unknown[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const liveState = (nativeKey: string): string | undefined =>
  (db.prepare('SELECT state FROM source_records WHERE native_key=?').get(nativeKey) as { state: string } | undefined)
    ?.state;

describe('runGmailSource on the browser path', () => {
  it('imports the mailbox and the thread mutes as with gog', async () => {
    const account = activateGmail(db, EMAIL, 0);
    const result = await runGmailSource(db, client(), account, {
      workDomains: [],
      signal: new AbortController().signal,
    });
    expect(result.yielded).not.toBe(true);
    expect(count('SELECT count(*) n FROM gmail_messages')).toBe(7);
    expect(result.gmailMutesChanged).toBe(true);
    expect(
      db.prepare('SELECT native_thread_id FROM gmail_muted_threads WHERE account_id=?').pluck().all(account.id),
    ).toEqual(['18c0000000000004']);
    expect(fixture.stateChanges()).toBe(0);
    expect(fixture.labels('18c0000000000001')).toContain('UNREAD');
  });

  it('resumes after a stop in the middle of a page with no duplicate record', async () => {
    const account = activateGmail(db, EMAIL, 0);
    const abort = new AbortController();
    let envelopes = 0;
    await expect(
      runGmailSource(db, client(abort.signal), account, {
        workDomains: [],
        signal: abort.signal,
        // The anchor and 1 list page commit; the stop lands while the next page is read.
        beforeAccept: async () => {
          if (++envelopes === 3) abort.abort(new Error('stopped'));
        },
      }),
    ).rejects.toThrow();
    const committed = count('SELECT count(*) n FROM gmail_messages');
    expect(committed).toBeGreaterThan(0);
    expect(committed).toBeLessThan(7);
    const resumed = await runGmailSource(db, client(), account, {
      workDomains: [],
      signal: new AbortController().signal,
    });
    expect(resumed.yielded).not.toBe(true);
    expect(count('SELECT count(*) n FROM gmail_messages')).toBe(7);
    expect(count('SELECT max(revision) n FROM source_records WHERE account_id=?', account.id)).toBe(1);
  });

  it('yields after a committed page and resumes from its checkpoint', async () => {
    const account = activateGmail(db, EMAIL, 0);
    const options = { workDomains: [], signal: new AbortController().signal, maxCommittedPages: 1 };
    let result = await runGmailSource(db, client(), account, options);
    expect(result.yielded).toBe(true);
    for (let cycles = 0; result.yielded && cycles < 20; cycles++)
      result = await runGmailSource(db, client(), account, options);
    expect(result.yielded).not.toBe(true);
    expect(count('SELECT count(*) n FROM gmail_messages')).toBe(7);
    expect(count('SELECT max(revision) n FROM source_records WHERE account_id=?', account.id)).toBe(1);
  });

  it('keeps a message current when a later read does not return it', async () => {
    const account = activateGmail(db, EMAIL, 0);
    const options = { workDomains: [], signal: new AbortController().signal };
    await runGmailSource(db, client(), account, options);
    // A message within the incremental overlap disappears from the provider: it is listed, but its raw message
    // and its details are gone. Another one is no longer listed at all.
    fixture.hide('18c0000000000001', 'raw');
    fixture.hide('18c0000000000003', 'all');
    const again = await runGmailSource(db, client(), account, options);
    expect(again.yielded).not.toBe(true);
    expect(liveState('18c0000000000001')).toBe('live');
    expect(liveState('18c0000000000003')).toBe('live');
    expect(count('SELECT count(*) n FROM gmail_messages')).toBe(7);
  });
});
