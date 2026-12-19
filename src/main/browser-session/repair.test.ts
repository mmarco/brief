import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { signedInRecord, writeSignedInRecord } from '../../db/browser/browserSignedInRecords';
import { slackAccountKey } from '../../db/slack/slackAccounts';
import { microsoftAccountKey } from '../../source/accountKeys';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { createSignInFixture, type SignInFixture } from '../../shared/node/browser-session/testing/signInFixture';
import type { BrowserAccountKey, BrowserProvider, BrowserRepairProgress } from '../../shared/web/browserSession';
import { ChromeUnavailableError, createBrowserSession, type BrowserSession } from './index';
import { dbSiteDataJournal } from './siteData';
import { runBrowserRepair, type BrowserRepairDeps } from './repair';
import { headlessOnly, quitVisibleChrome } from './testing/fakes';
import { browserProfileDir, ensureBrowserProfile } from './profile';
import * as signedInIdentities from './signedInIdentities';
import { stubSignInWindow } from './testing/signInWindow';

let fixture: SignInFixture;
let server: FixturePageServer;
beforeAll(async () => {
  fixture = createSignInFixture();
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-repair-pages'), { route: (r) => fixture.route(r) });
});
afterAll(() => server.close());

async function until(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('the condition did not hold in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const ada: BrowserAccountKey = { provider: 'google', accountKey: 'ada@example.com' };
const carol: BrowserAccountKey = { provider: 'google', accountKey: 'carol@example.com' };
const team: BrowserAccountKey = { provider: 'slack', accountKey: slackAccountKey('T0001', 'U0001') };
const first: BrowserAccountKey = { provider: 'whatsapp', accountKey: 'whatsapp:+15550001' };
const second: BrowserAccountKey = { provider: 'whatsapp', accountKey: 'whatsapp:+15550002' };

describe('the signed-in records of a repair', () => {
  const google = { ...ada, label: ada.accountKey, tenant: null };
  const slack = { ...team, label: 'Fixture workspace', tenant: 'T0001' };
  let db: Db;
  let deps: BrowserRepairDeps;
  let reads: BrowserProvider[];
  let onOpen: () => void;

  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    for (const account of [ada, team]) setBrowserAccountState(db, account, 'sign-in-needed', 1);
    reads = [];
    onOpen = () => undefined;
    vi.spyOn(signedInIdentities, 'readSignedInIdentityList').mockImplementation(async (_page, provider) => {
      reads.push(provider);
      return { identities: [provider === 'google' ? google : slack], complete: true };
    });
    deps = {
      db,
      now: () => 5,
      profileExists: () => true,
      log: vi.fn(),
      session: async () => ({
        visibility: stubSignInWindow(() => onOpen()),
        origins: server.origins,
        removeSiteData: async () => {
          throw new Error('Unexpected site-data removal');
        },
      }),
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  const repair = () => runBrowserRepair({ accounts: [ada, team] }, deps, () => undefined);
  const storeBoth = () => {
    writeSignedInRecord(db, 'google', [], 4);
    writeSignedInRecord(db, 'slack', [], 4);
  };

  it('reads no page before the window when every provider has a usable record', async () => {
    storeBoth();
    onOpen = () => expect(reads).toEqual([]);
    await repair();
    expect(reads).toEqual(['google', 'slack']);
  });

  it('reads live only the provider with no record', async () => {
    writeSignedInRecord(db, 'google', [], 4);
    onOpen = () => expect(reads).toEqual(['slack']);
    await repair();
    expect(reads).toEqual(['slack', 'google', 'slack']);
  });

  it('records each provider after the window closed', async () => {
    await repair();
    expect(signedInRecord(db, 'google')).toEqual({
      identities: [{ accountKey: ada.accountKey, label: ada.accountKey, tenant: null }],
      usable: true,
      recordedAt: 5,
    });
    expect(signedInRecord(db, 'slack')).toEqual({
      identities: [{ accountKey: team.accountKey, label: 'Fixture workspace', tenant: 'T0001' }],
      usable: true,
      recordedAt: 5,
    });
  });

  it('a cancelled repair leaves both records not usable', async () => {
    storeBoth();
    const cancel = new AbortController();
    deps.signal = cancel.signal;
    onOpen = () => cancel.abort();
    await repair();
    expect(signedInRecord(db, 'google')?.usable).toBe(false);
    expect(signedInRecord(db, 'slack')?.usable).toBe(false);
    expect(reads).toEqual([]);
  });

  it('writes 1 timing line without account keys', async () => {
    writeSignedInRecord(db, 'google', [], 4);
    await repair();
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[browser-session\] repair window providers=google,slack before=record,live session=\d+ms shown=\d+ms$/,
      ),
    );
  });
});

describe.skipIf(process.platform === 'win32')('runBrowserRepair on fixture pages', () => {
  let userData: string;
  let db: Db;
  let session: BrowserSession;
  let removals: BrowserProvider[];
  let deps: BrowserRepairDeps;
  let progress: BrowserRepairProgress[];
  /** The tab addresses of each visible start. */
  let visibleUrls: Array<readonly string[]>;
  const onProgress = (next: BrowserRepairProgress): void => void progress.push(next);
  const latest = (): BrowserRepairProgress | undefined => progress[progress.length - 1];

  beforeEach(() => {
    for (const provider of ['google', 'microsoft', 'slack', 'whatsapp'] as const) fixture.signOut(provider);
    userData = mkdtempSync(join(tmpdir(), 'brief-repair-'));
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    session = createBrowserSession({
      userData,
      executablePath: testChromiumPath(),
      extraArgs: TEST_CHROMIUM_ARGS,
      isUsable: () => true,
      idleStopMs: 600_000,
      origins: server.origins,
      siteDataJournal: dbSiteDataJournal(() => db),
      runtimeAdapter: (base) => {
        const port = headlessOnly(base);
        return { ...port, startVisible: (urls) => (visibleUrls.push(urls), port.startVisible(urls)) };
      },
    });
    visibleUrls = [];
    removals = [];
    const spied: BrowserSession = {
      ...session,
      removeSiteData: async (provider) => {
        removals.push(provider);
        await session.removeSiteData(provider);
      },
    };
    progress = [];
    deps = { db, now: () => 2_000, session: async () => spied, probeTimeoutMs: 1_000 };
  });

  afterEach(async () => {
    await session.shutdown();
    db.close();
    rmSync(userData, { recursive: true, force: true });
  });

  /** Waits until the visible window is open, as the user who looks at it. */
  const windowOpen = () => until(() => session.runtime.mode() === 'visible');
  /** The user closes the visible window: Chrome quits. */
  const closeWindow = () => quitVisibleChrome(userData);

  it('serves app pages only for the provider with no record before the window opens', async () => {
    await ensureBrowserProfile(userData);
    writeSignedInRecord(db, 'google', [], 4);
    const counts = [fixture.appPagesServed('google'), fixture.appPagesServed('slack')];
    const result = runBrowserRepair(
      { accounts: [ada, team] },
      {
        ...deps,
        profileExists: () => existsSync(browserProfileDir(userData)),
      },
      onProgress,
    );
    await windowOpen();
    const atOpen = [fixture.appPagesServed('google'), fixture.appPagesServed('slack')];
    await closeWindow();
    await result;
    expect(atOpen[0]).toBe(counts[0]);
    expect(atOpen[1]).toBeGreaterThan(counts[1]!);
  }, 90_000);

  it('binds each account whose identity signed in, and keeps the others when the window closes', async () => {
    // Spec: scenarios "One tab for each account" and "Partial repair".
    for (const account of [ada, carol, team]) setBrowserAccountState(db, account, 'sign-in-needed', 5);
    const result = runBrowserRepair({ accounts: [ada, carol, team] }, deps, onProgress);
    await windowOpen();
    expect(visibleUrls).toHaveLength(1);
    expect(visibleUrls[0]).toHaveLength(3);
    expect(latest()?.map((entry) => entry.state)).toEqual(['still-needed', 'still-needed', 'still-needed']);

    // The user signs in to Google as Ada in her tab, and closes the window before Carol and Slack.
    fixture.complete('google', { email: 'ada@example.com' }, { tab: 'ada@example.com' });
    await closeWindow();
    expect(await result).toEqual({
      kind: 'closed',
      progress: [
        { account: ada, state: 'repaired' },
        { account: carol, state: 'still-needed' },
        { account: team, state: 'still-needed' },
      ],
    });
    expect(browserAccountState(db, ada)).toBe('connected');
    expect(browserAccountState(db, carol)).toBe('sign-in-needed');
    expect(browserAccountState(db, team)).toBe('sign-in-needed');
    expect(fixture.typed()).toBe(0);
    expect(removals).toEqual([]);
    expect(session.runtime.mode()).toBe('hidden');
  }, 90_000);

  it('opens 1 WhatsApp tab for 2 numbers, binds the number that pairs and refuses the other', async () => {
    // Spec: scenario "Two WhatsApp numbers need sign-in".
    for (const account of [first, second]) setBrowserAccountState(db, account, 'sign-in-again', 5);
    const result = runBrowserRepair({ accounts: [first, second] }, deps, onProgress);
    await windowOpen();
    expect(visibleUrls).toEqual([[`${server.origins('whatsapp').app.web}/`]]);
    fixture.complete('whatsapp', { number: '15550001' });
    await closeWindow();
    expect(await result).toEqual({
      kind: 'closed',
      progress: [
        { account: first, state: 'repaired' },
        { account: second, state: 'still-needed', limit: { connectedLabel: '+15550001' } },
      ],
    });
    expect(browserAccountState(db, first)).toBe('connected');
    expect(browserAccountState(db, second)).toBe('sign-in-again');
  }, 90_000);

  it('signs in again to every upgraded account in 1 session, with 1 WhatsApp tab', async () => {
    // Spec: "Accounts connected before this capability sign in again", scenario "Sign in again to every account at once".
    const tenant = '11111111-2222-3333-4444-555555555555';
    const dan: BrowserAccountKey = {
      provider: 'microsoft',
      accountKey: microsoftAccountKey(tenant, 'dan@example.com'),
    };
    const upgraded = [ada, dan, team, first, second];
    for (const account of upgraded) setBrowserAccountState(db, account, 'sign-in-again', 5);
    const result = runBrowserRepair({ accounts: upgraded }, deps, onProgress);
    await windowOpen();
    expect(visibleUrls[0]).toHaveLength(4);
    fixture.complete('google', { email: 'ada@example.com' });
    fixture.complete('microsoft', { email: 'dan@example.com', tenant });
    fixture.complete('slack', { team: 'T0001', user: 'U0001' });
    fixture.complete('whatsapp', { number: '15550001' });
    await closeWindow();
    expect(await result).toEqual({
      kind: 'closed',
      progress: [
        { account: ada, state: 'repaired' },
        { account: dan, state: 'repaired' },
        { account: team, state: 'repaired' },
        { account: first, state: 'repaired' },
        { account: second, state: 'still-needed', limit: { connectedLabel: '+15550001' } },
      ],
    });
    for (const account of [ada, dan, team, first]) expect(browserAccountState(db, account)).toBe('connected');
    expect(browserAccountState(db, second)).toBe('sign-in-again');
  }, 90_000);

  it.each([false, true])(
    'cleans up a wrong sign-in according to whether another account holds the session: %s',
    async (hasOtherAccount) => {
      // Spec: "The signed-in identity must match the account", scenario "Wrong account in one tab".
      setBrowserAccountState(db, carol, 'sign-in-needed', 5);
      if (hasOtherAccount) setBrowserAccountState(db, ada, 'needs-update', 5);
      const result = runBrowserRepair({ accounts: [carol] }, deps, onProgress);
      await windowOpen();
      fixture.complete('google', { email: 'bob@example.com' });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(removals).toEqual([]);
      await closeWindow();
      expect(await result).toEqual({ kind: 'closed', progress: [{ account: carol, state: 'wrong-account' }] });
      expect(browserAccountState(db, carol)).toBe('sign-in-needed');
      expect(browserAccountState(db, { provider: 'google', accountKey: 'bob@example.com' })).toBeNull();
      expect(removals).toEqual(hasOtherAccount ? [] : ['google']);
    },
    90_000,
  );

  it('keeps the site data of a wrong sign-in when the same session repaired another account of the provider', async () => {
    for (const account of [ada, carol]) setBrowserAccountState(db, account, 'sign-in-needed', 5);
    const result = runBrowserRepair({ accounts: [ada, carol] }, deps, onProgress);
    await windowOpen();
    fixture.complete('google', { email: 'ada@example.com' }, { tab: 'ada@example.com' });
    fixture.complete('google', { email: 'bob@example.com' });
    await closeWindow();
    expect(await result).toEqual({
      kind: 'closed',
      progress: [
        { account: ada, state: 'repaired' },
        { account: carol, state: 'wrong-account' },
      ],
    });
    // Ada is connected, so Google's site data stays for her.
    expect(removals).toEqual([]);
  }, 90_000);

  it('opens no window and changes no account while Chrome is unavailable', async () => {
    // Spec: scenario "Chrome is not available for a repair".
    setBrowserAccountState(db, ada, 'sign-in-needed', 5);
    const served = fixture.signInPagesServed('google');
    const result = await runBrowserRepair(
      { accounts: [ada] },
      {
        ...deps,
        session: async () => {
          throw new ChromeUnavailableError('not-installed');
        },
      },
      onProgress,
    );
    expect(result).toEqual({ kind: 'unavailable', reason: 'not-installed' });
    expect(fixture.signInPagesServed('google')).toBe(served);
    expect(browserAccountState(db, ada)).toBe('sign-in-needed');
  });

  // Value: protects=the repair session shows its phase once and 1 result for each account
  // (clarify-source-connection-settings D1, design risk "The repair session"); fails_when=a phase is missing or an
  // account has no outcome; why_new=task 2.5; seam=none
  it('reports each phase and 1 outcome for each account', async () => {
    for (const account of [ada, carol, team]) setBrowserAccountState(db, account, 'sign-in-needed', 5);
    const phases: Array<[string, unknown?]> = [];
    const result = runBrowserRepair(
      { accounts: [ada, carol, team] },
      { ...deps, onPhase: (phase, results) => void phases.push(results ? [phase, results] : [phase]) },
      onProgress,
    );
    await windowOpen();
    expect(phases).toEqual([['opening'], ['open']]);
    fixture.complete('google', { email: 'ada@example.com' }, { tab: 'ada@example.com' });
    await closeWindow();
    await result;
    expect(phases).toEqual([
      ['opening'],
      ['open'],
      ['checking'],
      [
        'done',
        [
          { account: ada, label: null, outcome: 'connected' },
          { account: carol, label: null, outcome: 'nobody-signed-in' },
          { account: team, label: null, outcome: 'nobody-signed-in' },
        ],
      ],
    ]);
  }, 90_000);

  it('reports opening first and browser-missing for each account while Chrome is unavailable', async () => {
    setBrowserAccountState(db, ada, 'sign-in-needed', 5);
    const phases: Array<[string, unknown?]> = [];
    await runBrowserRepair(
      { accounts: [ada] },
      {
        ...deps,
        onPhase: (phase, results) => void phases.push(results ? [phase, results] : [phase]),
        session: async () => {
          throw new ChromeUnavailableError('not-installed');
        },
      },
      onProgress,
    );
    expect(phases).toEqual([['opening'], ['done', [{ account: ada, label: null, outcome: 'browser-missing' }]]]);
  });

  it('refuses a second repair while one is open', async () => {
    setBrowserAccountState(db, ada, 'sign-in-needed', 5);
    const open = runBrowserRepair({ accounts: [ada] }, deps, onProgress);
    await windowOpen();
    expect(await runBrowserRepair({ accounts: [ada] }, deps, () => undefined)).toEqual({ kind: 'busy' });
    await closeWindow();
    expect((await open).kind).toBe('closed');
  }, 90_000);
});
