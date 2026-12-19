import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LATEST_SCHEMA_VERSION, type Db } from '../../db/index';
import { openAt } from '../../db/testing/openAt';
import { browserAccounts, browserAccountState, setBrowserAccountState } from '../../db/browser/browserAccounts';
import { signedInRecord, writeSignedInRecord } from '../../db/browser/browserSignedInRecords';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import {
  startFixturePageServer,
  type FixturePageServer,
} from '../../shared/node/browser-session/testing/fixturePageServer';
import { createSignInFixture, type SignInFixture } from '../../shared/node/browser-session/testing/signInFixture';
import type { BrowserProvider, BrowserSignInPhase, BrowserSignInResultEntry } from '../../shared/web/browserSession';
import type { SignedInIdentity } from './identity';
import * as identityRead from './identity';
import { ChromeUnavailableError, createBrowserSession, type BrowserSession } from './index';
import { dbSiteDataJournal, type SiteDataDeps } from './siteData';
import {
  runBrowserSignIn,
  signInUrl,
  type BrowserSignInDeps,
  type BrowserSignInRequest,
  type BrowserSignInResult,
  type SignInSession,
} from './signIn';
import { createSignInProgress } from './signInProgress';
import type { VisibleSessionEnd } from './visibility';
import { headlessOnly, quitVisibleChrome } from './testing/fakes';
import { browserProfileDir } from './profile';
import * as signedInIdentities from './signedInIdentities';
import { stubSignInWindow } from './testing/signInWindow';

let fixture: SignInFixture;
let server: FixturePageServer;
beforeAll(async () => {
  fixture = createSignInFixture();
  server = await startFixturePageServer(join(tmpdir(), 'brief-no-sign-in-pages'), { route: (r) => fixture.route(r) });
});
afterAll(() => server.close());

/** Waits until `check` holds, as a test that plays the user waits for the window. */
async function until(check: () => boolean, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('the condition did not hold in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe.skipIf(process.platform === 'win32')('runBrowserSignIn on fixture pages', () => {
  let userData: string;
  let db: Db;
  let session: BrowserSession;
  let removals: BrowserProvider[];
  let deps: BrowserSignInDeps;

  beforeEach(() => {
    for (const provider of ['google', 'microsoft', 'slack', 'whatsapp'] as const) fixture.signOut(provider);
    userData = mkdtempSync(join(tmpdir(), 'brief-sign-in-'));
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    session = createBrowserSession({
      userData,
      executablePath: testChromiumPath(),
      extraArgs: TEST_CHROMIUM_ARGS,
      isUsable: () => true,
      idleStopMs: 600_000,
      origins: server.origins,
      siteDataJournal: dbSiteDataJournal(() => db),
      runtimeAdapter: headlessOnly,
    });
    removals = [];
    const spied: BrowserSession = {
      ...session,
      siteDataDeps: (withBrowser) => {
        const real = session.siteDataDeps(withBrowser);
        return {
          ...real,
          journal: { ...real.journal, request: (p, at) => (removals.push(p), real.journal.request(p, at)) },
        } satisfies SiteDataDeps;
      },
    };
    deps = { db, now: () => 1_000, session: async () => spied, probeTimeoutMs: 1_000 };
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

  it('signs in when the user completes the sign-in and closes the window, and types into no field', async () => {
    // Spec: "The user signs in manually in a visible window", scenario "Sign-in completes".
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    fixture.complete('google', { email: 'Ada@Example.com' });
    // The window does not close by itself: Brief cannot see inside it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(session.runtime.mode()).toBe('visible');
    await closeWindow();
    expect(await result).toEqual({
      kind: 'signed-in',
      identity: { provider: 'google', accountKey: 'ada@example.com', label: 'ada@example.com', tenant: null },
    });
    expect(browserAccounts(db, 'google')).toEqual([
      {
        account: { provider: 'google', accountKey: 'ada@example.com' },
        state: 'connected',
        label: 'ada@example.com',
        signedInAt: 1_000,
        updatedAt: 1_000,
      },
    ]);
    expect(fixture.typed()).toBe(0);
    expect(session.runtime.mode()).toBe('hidden');
  }, 90_000);

  it('does not serve a provider app page before a first Connect window opens', async () => {
    const served = fixture.appPagesServed('google');
    const result = runBrowserSignIn(
      { provider: 'google', mode: 'connect' },
      {
        ...deps,
        profileExists: () => existsSync(browserProfileDir(userData)),
      },
    );
    await windowOpen();
    const servedAtOpen = fixture.appPagesServed('google');
    await closeWindow();
    await result;
    expect(servedAtOpen).toBe(served);
  }, 90_000);

  it('changes no account when the user closes the window without a sign-in', async () => {
    // Spec: scenario "The user closes the window before sign-in completes".
    const result = runBrowserSignIn({ provider: 'slack', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    expect(await result).toEqual({ kind: 'closed' });
    expect(browserAccounts(db)).toEqual([]);
  }, 90_000);

  it('ends the window on Cancel and changes no account, also after a sign-in', async () => {
    // Spec: scenario "Cancel ends the sign-in window".
    const cancel = new AbortController();
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect', signal: cancel.signal }, deps);
    await windowOpen();
    fixture.complete('google', { email: 'ada@example.com' });
    cancel.abort();
    expect(await result).toEqual({ kind: 'closed' });
    expect(browserAccounts(db)).toEqual([]);
    expect(session.runtime.mode()).toBe('hidden');
  }, 90_000);

  it('connects the Google account that the user added beside a signed-in one', async () => {
    // Spec: google-accounts, multi-account sign-in (D2).
    fixture.complete('google', { email: 'ada@example.com' });
    setBrowserAccountState(db, { provider: 'google', accountKey: 'ada@example.com' }, 'connected', 5);
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    fixture.complete('google', { email: 'bob@example.com' });
    await closeWindow();
    expect(await result).toMatchObject({ kind: 'signed-in', identity: { accountKey: 'bob@example.com' } });
    expect(browserAccountState(db, { provider: 'google', accountKey: 'ada@example.com' })).toBe('connected');
  }, 90_000);

  it('reconnects the expected Google account when it is not the first signed-in account', async () => {
    fixture.complete('google', { email: 'ada@example.com' });
    const expected = { provider: 'google' as const, accountKey: 'bob@example.com' };
    setBrowserAccountState(db, expected, 'sign-in-needed', 5);
    const result = runBrowserSignIn({ provider: 'google', mode: 'reconnect', expected }, deps);
    await windowOpen();
    fixture.complete('google', { email: 'bob@example.com' });
    await closeWindow();
    expect(await result).toMatchObject({ kind: 'signed-in', identity: { accountKey: 'bob@example.com' } });
    expect(browserAccountState(db, expected)).toBe('connected');
    expect(removals).toEqual([]);
  }, 90_000);

  it('refuses another identity at Reconnect after the window closed, keeps the state and removes the unused session', async () => {
    // Spec: "The signed-in identity must match the account", scenario "Reconnect with another identity".
    const expected = { provider: 'google' as const, accountKey: 'ada@example.com' };
    setBrowserAccountState(db, expected, 'sign-in-needed', 5);
    const result = runBrowserSignIn({ provider: 'google', mode: 'reconnect', expected }, deps);
    await windowOpen();
    fixture.complete('google', { email: 'bob@example.com' });
    await new Promise((resolve) => setTimeout(resolve, 300));
    // Nothing is removed while the window is open.
    expect(removals).toEqual([]);
    await closeWindow();
    expect(await result).toMatchObject({ kind: 'wrong-account', identity: { accountKey: 'bob@example.com' } });
    expect(browserAccountState(db, expected)).toBe('sign-in-needed');
    expect(browserAccountState(db, { provider: 'google', accountKey: 'bob@example.com' })).toBeNull();
    expect(removals).toEqual(['google']);
  }, 90_000);

  it.each(['connected', 'needs-update', 'sign-in-needed'] as const)(
    'keeps the site data at a wrong Reconnect while another account is %s',
    async (state) => {
      const expected = { provider: 'google' as const, accountKey: 'ada@example.com' };
      setBrowserAccountState(db, expected, 'sign-in-needed', 5);
      setBrowserAccountState(db, { provider: 'google', accountKey: 'carol@example.com' }, state, 5);
      const result = runBrowserSignIn({ provider: 'google', mode: 'reconnect', expected }, deps);
      await windowOpen();
      fixture.complete('google', { email: 'bob@example.com' });
      await closeWindow();
      expect((await result).kind).toBe('wrong-account');
      expect(removals).toEqual([]);
    },
    90_000,
  );

  it('pairs WhatsApp as the paired number, refuses another number at Reconnect and removes its site data', async () => {
    // Spec: whatsapp-linked-device "A WhatsApp account is the phone number paired in the Brief-owned browser".
    const first = runBrowserSignIn({ provider: 'whatsapp', mode: 'connect' }, deps);
    await windowOpen();
    fixture.complete('whatsapp', { number: '15550001234' });
    await closeWindow();
    expect(await first).toMatchObject({
      kind: 'signed-in',
      identity: { provider: 'whatsapp', accountKey: 'whatsapp:+15550001234', label: '+15550001234' },
    });
    expect(fixture.typed()).toBe(0);
    const expected = { provider: 'whatsapp' as const, accountKey: 'whatsapp:+15550001234' };
    setBrowserAccountState(db, expected, 'sign-in-needed', 5);
    fixture.signOut('whatsapp');
    const again = runBrowserSignIn({ provider: 'whatsapp', mode: 'reconnect', expected }, deps);
    await windowOpen();
    fixture.complete('whatsapp', { number: '15550009999' });
    await closeWindow();
    expect(await again).toMatchObject({ kind: 'wrong-account', identity: { accountKey: 'whatsapp:+15550009999' } });
    expect(browserAccountState(db, expected)).toBe('sign-in-needed');
    expect(removals).toEqual(['whatsapp']);
  }, 90_000);

  it('refuses a second WhatsApp number before any window opens', async () => {
    setBrowserAccountState(db, { provider: 'whatsapp', accountKey: 'whatsapp:+15550001234' }, 'connected', 5, {
      label: '+15550001234',
      signedInAt: 5,
    });
    const served = fixture.signInPagesServed('whatsapp');
    expect(await runBrowserSignIn({ provider: 'whatsapp', mode: 'connect' }, deps)).toEqual({
      kind: 'limit',
      connectedLabel: '+15550001234',
    });
    expect(fixture.signInPagesServed('whatsapp')).toBe(served);
    expect(session.runtime.mode()).not.toBe('visible');
  });

  it('refuses Connect of an identity that is already connected', async () => {
    const held = { provider: 'google' as const, accountKey: 'ada@example.com' };
    setBrowserAccountState(db, held, 'connected', 5, { label: 'ada@example.com', signedInAt: 5 });
    const pending = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    fixture.complete('google', { email: 'ada@example.com' });
    await closeWindow();
    const result = await pending;
    expect(result).toMatchObject({ kind: 'already-connected', identity: { accountKey: 'ada@example.com' } });
    expect(browserAccounts(db, 'google')[0]).toMatchObject({ state: 'connected', updatedAt: 5 });
  }, 90_000);

  // Value: protects=a Connect whose window closes with exactly 1 unconnected session and no new identity binds that
  // session at once, with no second click in the chooser; fails_when=Connect gives `several-signed-in` or `closed`, or
  // binds nothing; why_new=owner decision on D3 of 2026-12-08 ("test to see if connected ... don't just go by the
  // window closing"), which reverses review 14.1 finding 10 for this case; seam=none
  it('binds the 1 unconnected session that was signed in before the window opened, with no second click (owner decision 2026-12-08)', async () => {
    // D3: the user selects Connect, the session is already there (a window closed early, a crash, or the kept session
    // of a disconnected account), and the user closes the window. Brief reads who is signed in and connects that one.
    fixture.complete('google', { email: 'ada@example.com' });
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    expect(await result).toEqual({
      kind: 'signed-in',
      identity: { provider: 'google', accountKey: 'ada@example.com', label: 'ada@example.com', tenant: null },
    });
    expect(browserAccounts(db, 'google')).toEqual([
      {
        account: { provider: 'google', accountKey: 'ada@example.com' },
        state: 'connected',
        label: 'ada@example.com',
        signedInAt: 1_000,
        updatedAt: 1_000,
      },
    ]);
    expect(fixture.typed()).toBe(0);
  }, 90_000);

  it('binds the 1 Slack workspace that was signed in before the window opened', async () => {
    fixture.complete('slack', { team: 'T0042', user: 'U0042', name: 'Team' });
    const result = runBrowserSignIn({ provider: 'slack', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    const settled = await result;
    expect(settled).toMatchObject({ kind: 'signed-in', identity: { provider: 'slack' } });
    expect(browserAccounts(db, 'slack').map((row) => row.state)).toEqual(['connected']);
  }, 90_000);

  it('binds the 1 WhatsApp number that was linked before the window opened', async () => {
    fixture.complete('whatsapp', { number: '15550001234' });
    const result = runBrowserSignIn({ provider: 'whatsapp', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    expect(await result).toMatchObject({ kind: 'signed-in', identity: { accountKey: 'whatsapp:+15550001234' } });
    expect(browserAccountState(db, { provider: 'whatsapp', accountKey: 'whatsapp:+15550001234' })).toBe('connected');
  }, 90_000);

  it('binds the 1 unconnected session beside a connected one, and does not bind the connected one again', async () => {
    fixture.complete('google', { email: 'ada@example.com' });
    fixture.complete('google', { email: 'bob@example.com' });
    const held = { provider: 'google' as const, accountKey: 'ada@example.com' };
    setBrowserAccountState(db, held, 'connected', 5, { label: 'ada@example.com', signedInAt: 5 });
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    expect(await result).toMatchObject({ kind: 'signed-in', identity: { accountKey: 'bob@example.com' } });
    expect(browserAccounts(db, 'google').map((row) => [row.account.accountKey, row.state, row.updatedAt])).toEqual([
      ['ada@example.com', 'connected', 5],
      ['bob@example.com', 'connected', 1_000],
    ]);
  }, 90_000);

  it('binds no unconnected session at Reconnect when the expected account did not sign in', async () => {
    fixture.complete('google', { email: 'ada@example.com' });
    const expected = { provider: 'google' as const, accountKey: 'bob@example.com' };
    setBrowserAccountState(db, expected, 'sign-in-needed', 5);
    const result = runBrowserSignIn({ provider: 'google', mode: 'reconnect', expected }, deps);
    await windowOpen();
    await closeWindow();
    expect(await result).toEqual({ kind: 'closed' });
    expect(browserAccountState(db, expected)).toBe('sign-in-needed');
    expect(browserAccountState(db, { provider: 'google', accountKey: 'ada@example.com' })).toBeNull();
    expect(removals).toEqual([]);
  }, 90_000);

  it('binds no account when several unconnected sessions were signed in before and none is new', async () => {
    fixture.complete('google', { email: 'ada@example.com' });
    fixture.complete('google', { email: 'bob@example.com' });
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    const settled = await result;
    expect(settled.kind).toBe('several-signed-in');
    expect(settled.kind === 'several-signed-in' ? settled.identities.map((i) => i.accountKey).sort() : []).toEqual([
      'ada@example.com',
      'bob@example.com',
    ]);
    expect(browserAccounts(db)).toEqual([]);
  }, 90_000);

  // Value: protects=the user picks 1 of several signed-in sessions in Settings, and Brief binds that one only, with no
  // window, after it reads that the session is still signed in; fails_when=a window opens, another session is bound, or
  // a session that is gone or connected is bound; why_new=first real app import 2026-12-06 (several-signed-in had no
  // choice in Settings); seam=none
  it('binds the chosen session of several signed-in sessions with no window, and only that one', async () => {
    fixture.complete('google', { email: 'ada@example.com' });
    fixture.complete('google', { email: 'bob@example.com' });
    const bob = { provider: 'google' as const, accountKey: 'bob@example.com' };
    expect(await runBrowserSignIn({ provider: 'google', mode: 'choose', expected: bob }, deps)).toMatchObject({
      kind: 'signed-in',
      identity: { accountKey: 'bob@example.com', label: 'bob@example.com' },
    });
    expect(session.runtime.mode()).toBe('hidden');
    expect(browserAccounts(db, 'google').map((row) => [row.account.accountKey, row.state])).toEqual([
      ['bob@example.com', 'connected'],
    ]);
    // Chosen again: it is connected already.
    expect(await runBrowserSignIn({ provider: 'google', mode: 'choose', expected: bob }, deps)).toMatchObject({
      kind: 'already-connected',
    });
    // A session that is not signed in any more binds nothing.
    const gone = { provider: 'google' as const, accountKey: 'cy@example.com' };
    expect(await runBrowserSignIn({ provider: 'google', mode: 'choose', expected: gone }, deps)).toEqual({
      kind: 'closed',
    });
    expect(browserAccounts(db, 'google')).toHaveLength(1);
  }, 90_000);

  it('changes nothing when every session signed in before is connected and none is new', async () => {
    fixture.complete('google', { email: 'ada@example.com' });
    const held = { provider: 'google' as const, accountKey: 'ada@example.com' };
    setBrowserAccountState(db, held, 'connected', 5, { label: 'ada@example.com', signedInAt: 5 });
    const result = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    await closeWindow();
    expect(await result).toEqual({ kind: 'closed' });
    expect(browserAccounts(db, 'google')[0]).toMatchObject({ state: 'connected', updatedAt: 5 });
  }, 90_000);

  it('opens no window while Chrome is unavailable', async () => {
    // Spec: "The supported browser must be installed", scenario "Chrome is not installed".
    const served = fixture.signInPagesServed('google');
    const result = await runBrowserSignIn(
      { provider: 'google', mode: 'connect' },
      {
        ...deps,
        session: async () => {
          throw new ChromeUnavailableError('not-installed');
        },
      },
    );
    expect(result).toEqual({ kind: 'unavailable', reason: 'not-installed' });
    expect(fixture.signInPagesServed('google')).toBe(served);
    expect(browserAccounts(db)).toEqual([]);
  });

  it('refuses a second sign-in while one is open, and the first continues', async () => {
    // Spec: scenario "Second sign-in of another provider".
    const first = runBrowserSignIn({ provider: 'google', mode: 'connect' }, deps);
    await windowOpen();
    expect(await runBrowserSignIn({ provider: 'slack', mode: 'connect' }, deps)).toEqual({ kind: 'busy' });
    fixture.complete('google', { email: 'ada@example.com' });
    await closeWindow();
    expect((await first).kind).toBe('signed-in');
  }, 90_000);
});

describe('the signed-in record of a Connect, Reconnect or Choose', () => {
  const ada: SignedInIdentity = {
    provider: 'google',
    accountKey: 'ada@example.com',
    label: 'ada@example.com',
    tenant: null,
  };
  const bob: SignedInIdentity = { ...ada, accountKey: 'bob@example.com', label: 'bob@example.com' };
  let db: Db;
  let profileExists: boolean;
  let identities: SignedInIdentity[];
  let reads: number;
  let onOpen: () => void;
  let deps: BrowserSignInDeps;

  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
    profileExists = true;
    identities = [];
    reads = 0;
    onOpen = () => undefined;
    vi.spyOn(signedInIdentities, 'readSignedInIdentityList').mockImplementation(async () => {
      reads += 1;
      return { identities, complete: true };
    });
    deps = {
      db,
      now: () => 5,
      profileExists: () => profileExists,
      log: vi.fn(),
      session: async () => ({
        visibility: stubSignInWindow(() => onOpen()),
        origins: () => ({
          signIn: 'http://signin.google.localhost:9',
          app: { mail: 'http://mail.google.localhost:9' },
          siteDataDomains: [],
        }),
        siteDataDeps: (withBrowser) => ({
          withBrowser,
          journal: dbSiteDataJournal(
            () => db,
            () => 8,
          ),
          now: () => 5,
          origins: server.origins,
        }),
      }),
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  const connect = (signal?: AbortSignal) =>
    runBrowserSignIn(
      {
        provider: 'google',
        mode: 'connect',
        ...(signal ? { signal } : {}),
      },
      deps,
    );
  const useRecord = () => writeSignedInRecord(db, 'google', [ada], 4);

  it('opens the first window with no read when there is no profile', async () => {
    profileExists = false;
    onOpen = () => {
      expect(reads).toBe(0);
      identities = [ada];
    };
    await expect(connect()).resolves.toMatchObject({ kind: 'signed-in', identity: ada });
  });

  it('uses the record of the last window and records the new identities in order', async () => {
    onOpen = () => {
      identities = [ada];
    };
    await expect(connect()).resolves.toMatchObject({ kind: 'signed-in', identity: ada });
    const previousReads = reads;
    onOpen = () => {
      expect(reads).toBe(previousReads);
      identities = [ada, bob];
    };
    await expect(connect()).resolves.toMatchObject({ kind: 'signed-in', identity: bob });
    expect(signedInRecord(db, 'google')).toEqual({
      identities: [
        { accountKey: ada.accountKey, label: ada.label, tenant: null },
        { accountKey: bob.accountKey, label: bob.label, tenant: null },
      ],
      usable: true,
      recordedAt: 5,
    });
  });

  it('reads live with no record', async () => {
    onOpen = () => expect(reads).toBe(1);
    await expect(connect()).resolves.toEqual({ kind: 'closed' });
  });

  it('marks the record not usable once the Reconnect window opens', async () => {
    useRecord();
    onOpen = () => {
      expect(reads).toBe(0);
      expect(signedInRecord(db, 'google')?.usable).toBe(false);
      identities = [ada];
    };
    await expect(
      runBrowserSignIn({ provider: 'google', mode: 'reconnect', expected: ada }, deps),
    ).resolves.toMatchObject({ kind: 'signed-in', identity: ada });
  });

  it('cancel leaves the record not usable and the next Connect reads live', async () => {
    useRecord();
    const cancel = new AbortController();
    onOpen = () => {
      identities = [ada, bob];
      cancel.abort();
    };
    await expect(connect(cancel.signal)).resolves.toEqual({ kind: 'closed' });
    expect(signedInRecord(db, 'google')?.usable).toBe(false);
    expect(reads).toBe(0);
    onOpen = () => expect(reads).toBe(1);
    await connect();
  });

  it('cancel before the window changes no record', async () => {
    useRecord();
    const previous = signedInRecord(db, 'google');
    await expect(connect(AbortSignal.abort())).resolves.toEqual({ kind: 'closed' });
    expect(reads).toBe(0);
    expect(signedInRecord(db, 'google')).toEqual(previous);
    expect(deps.log).not.toHaveBeenCalled();
  });

  it('leaves the record unusable if a Google page cannot be read after the window closes', async () => {
    useRecord();
    vi.mocked(signedInIdentities.readSignedInIdentityList).mockRestore();
    vi.spyOn(identityRead, 'readSignedInIdentity')
      .mockResolvedValueOnce({ kind: 'signed-in', identity: ada })
      .mockResolvedValue({ kind: 'needs-update' });
    await connect();
    expect(signedInRecord(db, 'google')).toEqual({
      identities: [{ accountKey: ada.accountKey, label: ada.label, tenant: null }],
      usable: false,
      recordedAt: 4,
    });
  });

  it('Choose records the identities that it read', async () => {
    identities = [ada, bob];
    await expect(runBrowserSignIn({ provider: 'google', mode: 'choose', expected: bob }, deps)).resolves.toMatchObject({
      kind: 'signed-in',
      identity: bob,
    });
    expect(signedInRecord(db, 'google')?.identities.map((identity) => identity.accountKey)).toEqual([
      ada.accountKey,
      bob.accountKey,
    ]);
    expect(deps.log).not.toHaveBeenCalled();
  });

  it('a refused Reconnect that removes the site data leaves an empty usable record', async () => {
    useRecord();
    setBrowserAccountState(db, ada, 'sign-in-needed', 4);
    onOpen = () => {
      identities = [bob];
    };
    await expect(runBrowserSignIn({ provider: 'google', mode: 'reconnect', expected: ada }, deps)).resolves.toEqual({
      kind: 'wrong-account',
      identity: bob,
    });
    expect(browserAccountState(db, ada)).toBe('sign-in-needed');
    expect(signedInRecord(db, 'google')).toEqual({ identities: [], usable: true, recordedAt: 8 });
  });

  it('writes 1 timing line with no account key', async () => {
    onOpen = () => {
      identities = [ada];
    };
    await connect();
    expect(deps.log).toHaveBeenCalledTimes(1);
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[browser-session\] sign-in window provider=google mode=connect before=live session=\d+ms shown=\d+ms$/,
      ),
    );
  });
});

describe('the Microsoft sign-in page (add-browser-session-sources task 7.4)', () => {
  const origins = {
    signIn: 'http://signin.microsoft.localhost:9',
    app: { mail: 'http://mail.microsoft.localhost:9' },
    siteDataDomains: [],
  };
  it("adds an account through Microsoft's account picker, and reconnects one account by its address", () => {
    expect(signInUrl({ provider: 'microsoft', mode: 'connect' }, origins)).toBe(
      'http://signin.microsoft.localhost:9/?prompt=select_account',
    );
    expect(
      signInUrl(
        {
          provider: 'microsoft',
          mode: 'reconnect',
          expected: { provider: 'microsoft', accountKey: '11111111-1111-1111-1111-111111111111:me@contoso.com' },
        },
        origins,
      ),
    ).toBe('http://mail.microsoft.localhost:9/mail/?login_hint=me%40contoso.com');
  });
});

// Value: protects=the connect block follows what main saw and states why a sign-in connected nothing
// (clarify-source-connection-settings D1, D2); fails_when=`opening` comes late, `done` is lost when the sign-in throws,
// or a cancel, a time limit or a missing Chrome reads as a closed window; why_new=task 2.3; seam=the visible session is
// a stub that returns a given end and result, so no Chrome starts
describe('runBrowserSignIn phases and outcomes', () => {
  type Report = [BrowserSignInPhase, BrowserSignInResultEntry?];
  const ada: SignedInIdentity = {
    provider: 'google',
    accountKey: 'ada@example.com',
    label: 'ada@example.com',
    tenant: null,
  };
  let db: Db;
  beforeEach(() => {
    db = openAt(':memory:', LATEST_SCHEMA_VERSION);
  });
  afterEach(() => db.close());

  /** A session whose visible window ends with `ended` and whose read after the window gives `value`. */
  function stubSession(o: { ended?: VisibleSessionEnd; value?: BrowserSignInResult; error?: Error }): SignInSession {
    const visibility = {
      openSession: async (session: { onPhase?: (phase: 'open' | 'checking') => void }) => {
        if (o.error) throw o.error;
        session.onPhase?.('open');
        session.onPhase?.('checking');
        return { kind: 'ended', ended: o.ended ?? 'closed', value: o.value ?? { kind: 'closed' } };
      },
    };
    return {
      visibility,
      origins: () => ({ signIn: 'http://signin.google.localhost:9', app: { mail: 'http://mail.google.localhost:9' } }),
      siteDataDeps: () => ({}),
    } as unknown as SignInSession;
  }

  async function run(
    session: () => Promise<SignInSession>,
    request: Omit<BrowserSignInRequest, 'provider'> & { provider?: BrowserProvider } = { mode: 'connect' },
  ) {
    const reports: Report[] = [];
    const result = runBrowserSignIn(
      { provider: 'google', ...request },
      { db, now: () => 1_000, session, onPhase: (phase, entry) => void reports.push(entry ? [phase, entry] : [phase]) },
    );
    return { result, reports };
  }

  it('reports opening first and before the browser session is ready, then each phase, then done', async () => {
    let ready!: (session: SignInSession) => void;
    const { result, reports } = await run(() => new Promise((resolve) => (ready = resolve)));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(reports).toEqual([['opening']]);
    ready(stubSession({ ended: 'closed', value: { kind: 'signed-in', identity: ada } }));
    expect(await result).toEqual({ kind: 'signed-in', identity: ada });
    expect(reports).toEqual([
      ['opening'],
      ['open'],
      ['checking'],
      ['done', { accountKey: 'ada@example.com', label: 'ada@example.com', outcome: 'connected' }],
    ]);
  });

  it('reports opening before the account-limit read refuses, and done with the label of the connected account', async () => {
    setBrowserAccountState(db, { provider: 'whatsapp', accountKey: 'whatsapp:+15550001234' }, 'connected', 5, {
      label: '+15550001234',
      signedInAt: 5,
    });
    const { result, reports } = await run(async () => stubSession({}), { provider: 'whatsapp', mode: 'connect' });
    expect(await result).toEqual({ kind: 'limit', connectedLabel: '+15550001234' });
    expect(reports).toEqual([['opening'], ['done', { accountKey: null, label: '+15550001234', outcome: 'limit' }]]);
  });

  it('reports done with failed when the sign-in throws, and throws', async () => {
    const { result, reports } = await run(async () => stubSession({ error: new Error('read failed') }));
    await expect(result).rejects.toThrow('read failed');
    expect(reports).toEqual([['opening'], ['done', { accountKey: null, label: null, outcome: 'failed' }]]);
  });

  it('maps the end of the window and the result to an outcome', async () => {
    const outcome = async (session: () => Promise<SignInSession>, request?: Omit<BrowserSignInRequest, 'provider'>) => {
      const { result, reports } = await run(session, request);
      await result;
      return reports.at(-1)?.[1]?.outcome;
    };
    expect(await outcome(async () => stubSession({ ended: 'closed' }))).toBe('nobody-signed-in');
    expect(await outcome(async () => stubSession({ ended: 'cancelled' }))).toBe('cancelled');
    expect(await outcome(async () => stubSession({ ended: 'timeout' }))).toBe('timeout');
    expect(
      await outcome(async () => {
        throw new ChromeUnavailableError('not-installed');
      }),
    ).toBe('browser-missing');
    expect(await outcome(async () => stubSession({ value: { kind: 'signed-in', identity: ada } }))).toBe('connected');
    expect(await outcome(async () => stubSession({ value: { kind: 'already-connected', identity: ada } }))).toBe(
      'already-connected',
    );
    expect(
      await outcome(async () => stubSession({ value: { kind: 'several-signed-in', identities: [ada, ada] } })),
    ).toBe('several-signed-in');
    expect(
      await outcome(async () => stubSession({ value: { kind: 'wrong-account', identity: ada } }), {
        mode: 'reconnect',
        expected: { provider: 'google', accountKey: 'bob@example.com' },
      }),
    ).toBe('wrong-account');
  });

  it('maps a busy window to busy', async () => {
    const busy = {
      visibility: { openSession: async () => ({ kind: 'busy' }) },
      origins: () => ({ signIn: 'http://signin.google.localhost:9', app: { mail: 'http://mail.google.localhost:9' } }),
    } as unknown as SignInSession;
    const { result, reports } = await run(async () => busy);
    expect(await result).toEqual({ kind: 'busy' });
    expect(reports.at(-1)).toEqual(['done', { accountKey: null, label: null, outcome: 'busy' }]);
  });

  // Value: protects=a second sign-in that gets `busy` does not replace the phase of the sign-in of that provider that
  // runs (review F6); fails_when=the progress shows the busy result while the first window is open; why_new=CSCS review
  // F6; seam=the visible session is a stub
  it('keeps the progress of the running sign-in when a second sign-in of the provider gets busy', async () => {
    const progress = createSignInProgress({ send: () => undefined });
    let close!: () => void;
    let running = false;
    const visibility = {
      openSession: async (o: {
        onPhase?: (phase: 'open' | 'checking') => void;
      }): Promise<{ kind: 'busy' } | { kind: 'ended'; ended: VisibleSessionEnd; value: BrowserSignInResult }> => {
        if (running) return { kind: 'busy' };
        running = true;
        o.onPhase?.('open');
        await new Promise<void>((resolve) => (close = resolve));
        o.onPhase?.('checking');
        running = false;
        return { kind: 'ended', ended: 'closed', value: { kind: 'signed-in', identity: ada } };
      },
    };
    const session = async () =>
      ({
        visibility,
        origins: () => ({
          signIn: 'http://signin.google.localhost:9',
          app: { mail: 'http://mail.google.localhost:9' },
        }),
        siteDataDeps: () => ({}),
      }) as unknown as SignInSession;
    const start = (request: BrowserSignInRequest) => {
      const report = progress.reporter({
        provider: request.provider,
        source: 'gmail',
        mode: request.mode,
        accountKey: request.expected?.accountKey ?? null,
      });
      return runBrowserSignIn(request, {
        db,
        now: () => 1_000,
        session,
        onPhase: (phase, entry) => report(phase, entry),
      });
    };
    const first = start({ provider: 'google', mode: 'connect' });
    await vi.waitFor(() => expect(progress.current()[0]?.phase).toBe('open'));
    const second = await start({
      provider: 'google',
      mode: 'reconnect',
      expected: { provider: 'google', accountKey: 'bob@example.com' },
    });
    expect(second).toEqual({ kind: 'busy' });
    expect(progress.current()).toEqual([
      { provider: 'google', source: 'gmail', mode: 'connect', accountKey: null, phase: 'open', results: null },
    ]);
    close();
    await first;
    expect(progress.current()[0]?.results).toEqual([
      { accountKey: 'ada@example.com', label: 'ada@example.com', outcome: 'connected' },
    ]);
  });
});
