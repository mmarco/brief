import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Page } from 'playwright-core';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { pendingSiteDataRemovals } from '../../db/browser/browserSiteDataRemovals';
import { signedInRecord, writeSignedInRecord } from '../../db/browser/browserSignedInRecords';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { createBrowserSession, createLazyBrowserSession, type BrowserSession, type LazyBrowserSession } from './index';
import { browserAccountUsable } from './leases';
import { browserProfileDir, ensureBrowserProfile } from './profile';
import { dbSiteDataJournal } from './siteData';
import { browserAccountsToRelease, releaseBrowserSession } from './disconnect';

const PAGE = `<!doctype html><title>site data</title><body><script>
  if (location.search === '?set') document.cookie = 'sid=held; max-age=3600; path=/';
  document.body.textContent = 'cookie=' + document.cookie;
</script></body>`;

const ada: BrowserAccountKey = { provider: 'google', accountKey: 'ada@example.com' };
const bob: BrowserAccountKey = { provider: 'google', accountKey: 'bob@example.com' };
const team: BrowserAccountKey = { provider: 'slack', accountKey: 'slack:T0001:U0001' };
const never = () => new AbortController().signal;

let server: FixturePageServer;
beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-disconnect-pages'), {
    route: () => ({ type: 'text/html; charset=utf-8', body: PAGE }),
  });
});
afterAll(() => server.close());

describe.skipIf(process.platform === 'win32')('releaseBrowserSession with the test Chromium', () => {
  let userData: string;
  let db: Db;
  let lazy: LazyBrowserSession;

  beforeEach(() => {
    userData = mkdtempSync(join(tmpdir(), 'brief-disconnect-'));
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    for (const account of [ada, bob, team]) setBrowserAccountState(db, account, 'connected', 1);
    lazy = createLazyBrowserSession(async () =>
      createBrowserSession({
        userData,
        executablePath: testChromiumPath(),
        extraArgs: TEST_CHROMIUM_ARGS,
        isUsable: browserAccountUsable(() => db),
        idleStopMs: 600_000,
        origins: server.origins,
        siteDataJournal: dbSiteDataJournal(() => db),
      }),
    );
  });
  afterEach(async () => {
    await lazy.shutdown();
    db.close();
    rmSync(userData, { recursive: true, force: true });
  });

  const deps = () => ({ db, userData, session: lazy, now: () => 9 });
  const visit = async (account: BrowserAccountKey, query = ''): Promise<string> => {
    const session: BrowserSession = await lazy.get();
    return session.withAccountPage(
      account,
      async (page: Page) => {
        await page.goto(
          `${server.origins(account.provider).app[account.provider === 'google' ? 'mail' : 'client']}/${query}`,
        );
        return (await page.textContent('body')) ?? '';
      },
      never(),
    );
  };

  it('keeps the site data for a connected sibling and refuses a lease of the disconnected account', async () => {
    // Spec: scenario "Disconnect one of two Google accounts".
    await visit(bob, '?set');
    await visit(team, '?set');
    const requests = server.requests().length;
    await releaseBrowserSession(ada, deps());
    expect(server.requests().length).toBe(requests);
    expect(browserAccountState(db, ada)).toBeNull();
    // A scheduled check of the disconnected account does not start.
    await expect((await lazy.get()).leases.acquire(ada, never())).rejects.toThrow(/not usable/);
    expect(await visit(bob)).toBe('cookie=sid=held');
  }, 120_000);

  it("removes the provider's site data with its last account and keeps Slack's", async () => {
    // Spec: scenario "Disconnect the last account of a provider".
    await visit(bob, '?set');
    await visit(team, '?set');
    await releaseBrowserSession(ada, deps());
    const requests = server.requests().length;
    await releaseBrowserSession(bob, deps());
    expect(server.requests().length).toBe(requests);
    expect(pendingSiteDataRemovals(db)).toEqual([]);
    expect(await visit(team)).toBe('cookie=sid=held');
    // A new Google account reads no cookie of the earlier ones.
    setBrowserAccountState(db, { provider: 'google', accountKey: 'carol@example.com' }, 'connected', 10);
    expect(await visit({ provider: 'google', accountKey: 'carol@example.com' })).toBe('cookie=');
  }, 120_000);

  it('deletes the profile directory with the last account of all', async () => {
    // Spec: scenario "Disconnect the last account of all".
    await visit(team, '?set');
    await releaseBrowserSession(ada, deps());
    await releaseBrowserSession(bob, deps());
    expect(existsSync(browserProfileDir(userData))).toBe(true);
    await releaseBrowserSession(team, deps());
    expect(existsSync(browserProfileDir(userData))).toBe(false);
    expect((await lazy.get()).runtime.mode()).toBe('stopped');
    expect(pendingSiteDataRemovals(db)).toEqual([]);
  }, 120_000);

  it('changes nothing for an account without a browser session', async () => {
    const before = server.requests().length;
    await releaseBrowserSession({ provider: 'whatsapp', accountKey: 'whatsapp:+15550001' }, deps());
    expect(lazy.current()).toBeNull();
    expect(server.requests().length).toBe(before);
  });
});

describe('browserAccountsToRelease', () => {
  let db: Db;
  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  });
  afterEach(() => db.close());

  it('releases a Google account only when none of its 4 sources stays enabled', () => {
    // Disconnect of Drive alone keeps the Google session: Gmail of that account still uses it.
    const gmail = activateGmail(db, 'ada@example.com', 0);
    expect(browserAccountsToRelease(db, 'google-drive', ['ada@example.com'])).toEqual([]);
    db.prepare('UPDATE source_connections SET enabled=0 WHERE account_id=?').run(gmail.id);
    expect(browserAccountsToRelease(db, 'gmail', ['ada@example.com'])).toEqual([ada]);
    // iMessage and Obsidian never use the browser session.
    expect(browserAccountsToRelease(db, 'imessage', ['x'])).toEqual([]);
  });
});

describe('releaseBrowserSession and a crash (review 14.1, finding 5)', () => {
  let db: Db;
  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  });
  afterEach(() => db.close());

  it('journals the site-data removal with the account deletion, before it waits for the lease', async () => {
    setBrowserAccountState(db, ada, 'connected', 1);
    setBrowserAccountState(db, team, 'connected', 1);
    // Brief stops while the account's request in flight settles: the wait never ends.
    const crashed = new Error('brief stopped');
    const session = {
      get: () => Promise.reject(crashed),
      current: () => ({ leases: { whenReleased: () => Promise.reject(crashed) } }),
      shutdown: () => Promise.resolve(),
    } as unknown as Parameters<typeof releaseBrowserSession>[1]['session'];
    await expect(releaseBrowserSession(ada, { db, userData: '/nonexistent', session, now: () => 9 })).rejects.toBe(
      crashed,
    );
    // The removal runs from the journal at the next start.
    expect(browserAccountState(db, ada)).toBeNull();
    expect(pendingSiteDataRemovals(db)).toEqual([{ provider: 'google', requestedAt: 9 }]);
  });
});

describe('releaseBrowserSession and the signed-in chooser (task 17.13)', () => {
  let db: Db;
  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  });
  afterEach(() => db.close());

  it('a cancelled removal leaves the record not usable', async () => {
    setBrowserAccountState(db, ada, 'connected', 1);
    const identities = [{ accountKey: ada.accountKey, label: ada.accountKey, tenant: null }];
    writeSignedInRecord(db, 'google', identities, 4);
    const session = {
      get: async () => {
        throw new Error('Unexpected site-data removal');
      },
      current: () => ({
        leases: {
          whenReleased: async () => {
            setBrowserAccountState(db, bob, 'connected', 9);
          },
        },
      }),
      shutdown: async () => {
        throw new Error('Unexpected shutdown');
      },
    } as unknown as Parameters<typeof releaseBrowserSession>[1]['session'];
    await releaseBrowserSession(ada, { db, userData: '/nonexistent', session, now: () => 8 });
    expect(pendingSiteDataRemovals(db)).toEqual([]);
    expect(signedInRecord(db, 'google')).toEqual({ identities, usable: false, recordedAt: 4 });
  });

  it.each([true, false])(
    'releasing the last account deletes every record (profile exists: %s)',
    async (profileExists) => {
      const userData = mkdtempSync(join(tmpdir(), 'brief-disconnect-records-'));
      try {
        setBrowserAccountState(db, ada, 'connected', 1);
        writeSignedInRecord(db, 'google', [], 4);
        writeSignedInRecord(db, 'slack', [], 4);
        if (profileExists) await ensureBrowserProfile(userData);
        const session = createLazyBrowserSession(async () => {
          throw new Error('Unexpected Chrome start');
        });
        await releaseBrowserSession(ada, { db, userData, session, now: () => 5 });
        expect(existsSync(browserProfileDir(userData))).toBe(false);
        expect(signedInRecord(db, 'google')).toBeNull();
        expect(signedInRecord(db, 'slack')).toBeNull();
      } finally {
        rmSync(userData, { recursive: true, force: true });
      }
    },
  );

  // Value: protects=Add Google account after a Disconnect of the last Google account offers no session that the
  // Disconnect removed; fails_when=main keeps the chooser's sessions of a provider whose site data goes;
  // why_new=removal review 17.13 item 8 (the chooser still showed after a Disconnect)
  it("tells main that a provider's sessions go with its last account, and not before", async () => {
    for (const account of [ada, bob, team]) setBrowserAccountState(db, account, 'connected', 1);
    const gone: string[] = [];
    const session = {
      get: async () => ({ removeSiteData: async () => undefined }),
      current: () => ({ leases: { whenReleased: async () => undefined } }),
      shutdown: async () => undefined,
    } as unknown as Parameters<typeof releaseBrowserSession>[1]['session'];
    const deps = { db, userData: '/nonexistent', session, now: () => 9, sessionsGone: (p: string) => gone.push(p) };
    await releaseBrowserSession(ada, deps);
    expect(gone).toEqual([]);
    await releaseBrowserSession(bob, deps);
    expect(gone).toEqual(['google']);
  });
});
