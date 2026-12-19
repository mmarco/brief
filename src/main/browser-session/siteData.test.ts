import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CDPSession, Page } from 'playwright-core';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { pendingSiteDataRemovals, requestSiteDataRemoval } from '../../db/browser/browserSiteDataRemovals';
import { signedInRecord, writeSignedInRecord } from '../../db/browser/browserSignedInRecords';
import type { AttachedBrowser } from '../../shared/node/browser-session/attach';
import type { BrowserAccountKey } from '../../shared/web/browserSession';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { createBrowserSession, type BrowserSession } from './index';
import {
  dbSiteDataJournal,
  removeProviderSiteData,
  replayPendingSiteDataRemovals,
  type SiteDataDeps,
} from './siteData';
import { siteDataBrowser } from './testing/siteDataBrowser';
import { FakeRuntime } from './testing/fakes';

/** A page that stores a cookie and a local-storage value on `?set`, and shows what it holds. */
const PAGE = `<!doctype html><title>site data</title><body><script>
  if (location.search === '?set') {
    document.cookie = 'sid=held; max-age=3600; path=/';
    localStorage.setItem('k', 'held');
  }
  document.body.textContent = 'cookie=' + document.cookie + ';local=' + localStorage.getItem('k');
</script></body>`;

const google: BrowserAccountKey = { provider: 'google', accountKey: 'a@example.com' };
const slack: BrowserAccountKey = { provider: 'slack', accountKey: 'T1' };
const never = () => new AbortController().signal;

let server: FixturePageServer;
beforeAll(async () => {
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-site-data-pages'), {
    route: () => ({ type: 'text/html; charset=utf-8', body: PAGE }),
  });
});
afterAll(() => server.close());

describe('the record of a provider whose site data is removed', () => {
  let db: Db;
  let deps: SiteDataDeps;
  const identities = [{ accountKey: google.accountKey, label: google.accountKey, tenant: null }];

  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    writeSignedInRecord(db, 'google', identities, 4);
    deps = {
      journal: dbSiteDataJournal(
        () => db,
        () => 8,
      ),
      now: () => 5,
      origins: server.origins,
      withBrowser: (run) => run(siteDataBrowser),
    };
  });
  afterEach(() => db.close());

  it.each(['request', 'replay'])('a completed removal through %s writes an empty usable record', async (path) => {
    if (path === 'request') await removeProviderSiteData('google', deps);
    else {
      requestSiteDataRemoval(db, 'google', 5);
      await replayPendingSiteDataRemovals(deps);
    }
    expect(deps.journal.pending()).toEqual([]);
    expect(signedInRecord(db, 'google')).toEqual({ identities: [], usable: true, recordedAt: 8 });
  });

  it('a failed removal leaves the record not usable', async () => {
    deps.withBrowser = async () => {
      throw new Error('Chrome stopped');
    };
    await expect(removeProviderSiteData('google', deps)).rejects.toThrow('Chrome stopped');
    expect(deps.journal.pending()).toEqual(['google']);
    expect(signedInRecord(db, 'google')).toEqual({ identities, usable: false, recordedAt: 4 });
  });

  it('invalidates the record as soon as a removal queues behind the visible session', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'brief-queued-removal-'));
    const session = createBrowserSession({
      userData,
      executablePath: 'unused',
      isUsable: () => true,
      origins: server.origins,
      runtimeAdapter: () => new FakeRuntime(),
      attach: async () => ({ ...siteDataBrowser, close: async () => undefined }) as AttachedBrowser,
      siteDataJournal: deps.journal,
    });
    const held = await session.leases.holdAll();
    const removal = session.removeSiteData('google');
    const pendingWhileHeld = pendingSiteDataRemovals(db).map(({ provider }) => provider);
    const recordWhileHeld = signedInRecord(db, 'google');
    held.release();
    try {
      await removal;
      expect(pendingWhileHeld).toEqual(['google']);
      expect(recordWhileHeld?.usable).toBe(false);
    } finally {
      await session.shutdown();
      rmSync(userData, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('provider site data with the test Chromium', () => {
  let userData: string;
  let db: Db;
  const sessions: BrowserSession[] = [];

  const newSession = (): BrowserSession => {
    const session = createBrowserSession({
      userData,
      executablePath: testChromiumPath(),
      extraArgs: TEST_CHROMIUM_ARGS,
      isUsable: () => true,
      idleStopMs: 600_000,
      origins: server.origins,
      siteDataJournal: dbSiteDataJournal(() => db),
    });
    sessions.push(session);
    return session;
  };

  const visit = (session: BrowserSession, account: BrowserAccountKey, query = ''): Promise<string> =>
    session.withAccountPage(
      account,
      async (page: Page) => {
        const app = account.provider === 'google' ? 'mail' : 'client';
        await page.goto(`${server.origins(account.provider).app[app]}/${query}`);
        return (await page.textContent('body')) ?? '';
      },
      never(),
    );

  afterEach(async () => {
    for (const session of sessions.splice(0)) await session.shutdown();
    db?.close();
    rmSync(userData, { recursive: true, force: true });
  });

  it("removes Google's cookies and storage and keeps Slack's, with no request to a provider", async () => {
    // Spec: "Disconnect removes the provider's site data", scenario "Disconnect the last account of a provider".
    userData = mkdtempSync(join(tmpdir(), 'brief-site-data-'));
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    const session = newSession();
    expect(await visit(session, google, '?set')).toBe('cookie=sid=held;local=held');
    expect(await visit(session, slack, '?set')).toBe('cookie=sid=held;local=held');
    const otherOrigin = new URL(server.origins('google').signIn);
    otherOrigin.hostname = 'archive.' + otherOrigin.hostname;
    const visitOtherOrigin = (set: boolean) =>
      session.withAccountPage(
        google,
        async (page) => {
          await page.route(otherOrigin.href, (route) =>
            route.fulfill({ contentType: 'text/html', body: '<title>Archive</title>' }),
          );
          await page.goto(otherOrigin.href);
          const stored = await page.evaluate((write) => {
            if (write) localStorage.setItem('archive', 'held');
            return localStorage.getItem('archive');
          }, set);
          await page.goto('about:blank');
          return stored;
        },
        never(),
      );
    expect(await visitOtherOrigin(true)).toBe('held');

    const cdpPrototype = await session.withAccountPage(
      google,
      async (page) => {
        const cdp = await page.context().newCDPSession(page);
        await cdp.detach();
        return Object.getPrototypeOf(cdp) as CDPSession;
      },
      never(),
    );
    const commands = vi.spyOn(cdpPrototype, 'send');
    const requests = server.requests().length;
    try {
      await session.removeSiteData('google');
      const methods = commands.mock.calls.map(([method]) => method);
      expect(methods).toContain('Storage.clearDataForOrigin');
      expect(methods.filter((method) => /get.*cookies/i.test(method))).toEqual([]);
    } finally {
      commands.mockRestore();
    }
    expect(server.requests().length).toBe(requests);
    expect(pendingSiteDataRemovals(db)).toEqual([]);
    expect(await visitOtherOrigin(false)).toBeNull();

    expect(await visit(session, google)).toBe('cookie=;local=null');
    expect(await visit(session, slack)).toBe('cookie=sid=held;local=held');
  }, 120_000);

  it('completes a journaled removal at the next start, before a lease of that provider', async () => {
    // Spec: scenario "Brief stops during Disconnect".
    userData = mkdtempSync(join(tmpdir(), 'brief-site-data-'));
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    const first = newSession();
    await visit(first, google, '?set');
    await visit(first, slack, '?set');
    // Brief stops after the journal row and before the removal.
    requestSiteDataRemoval(db, 'google', 1);
    await first.shutdown();

    const next = newSession();
    const seen = await next.withAccountPage(
      google,
      async (page) => {
        const pending = pendingSiteDataRemovals(db).length;
        await page.goto(`${server.origins('google').app.mail}/`);
        return { pending, body: await page.textContent('body') };
      },
      never(),
    );
    expect(seen).toEqual({ pending: 0, body: 'cookie=;local=null' });
    expect(await visit(next, slack)).toBe('cookie=sid=held;local=held');
  }, 120_000);
});
