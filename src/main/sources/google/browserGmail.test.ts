/**
 * Gmail on the browser path in main (add-browser-session-sources task 4.5): Connect through the browser sign-in,
 * the run spec with the browser session and no token, a scheduled check, the Settings row and the diagnostics.
 * The browser port is a fake.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-gmail-browser-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US' },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: vi.fn(async () => undefined) },
  safeStorage: { isEncryptionAvailable: () => true },
}));
const { open } = await import('../../../db');
const { activateGmail, finishGmailImport } = await import('../../../db/gmail/gmailAccounts');
const { activateGoogleDrive, advanceGoogleDriveCorpus, completeGoogleDriveCheck } =
  await import('../../../db/google/googleDriveAccounts');
const { getSourceConnection } = await import('../../../db/source/sourceAccounts');
const { googleSourceAccounts } = await import('../../../db/google/googleAccounts');
const { setBrowserAccountState } = await import('../../../db/browser/browserAccounts');
const { GoogleSignIn } = await import('./signIn');
const { GoogleAccountRows } = await import('./accountRows');
const { GoogleAccountRuns } = await import('./accountRuns');
const { dispatchGoogleSync } = await import('../../google/googleSyncDispatch');
const { createGmailSource } = await import('./gmail');
type GoogleShared = import('./shared').GoogleShared;
type GoogleSourceBehavior = import('./shared').GoogleSourceBehavior;
const { browserSignInOutcome } = await import('../../browser-session/signIn');
const { BrowserNeedsUpdateError, BrowserSignInNeededError } =
  await import('../../../shared/node/browser-session/errors');
type Db = import('../../../db').Db;
type GoogleBrowserPort = import('./browserGmail').GoogleBrowserPort;

const KEY = 'ana@example.com';
const ORIGINS = {
  signIn: 'http://signin.google.localhost:9',
  app: { mail: 'http://mail.google.localhost:9' },
  siteDataDomains: ['google.localhost'],
};
let dir: string;
let db: Db;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-gmail-browser-db-'));
  db = open(join(dir, 'brief.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function port(result: Awaited<ReturnType<GoogleBrowserPort['signIn']>>) {
  const requests: unknown[] = [];
  const browser: GoogleBrowserPort = {
    signIn: async (request) => {
      requests.push(request);
      if (result.kind === 'signed-in')
        setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
      return result;
    },
    spec: async (accountKey) => ({
      endpoint: 'ws://127.0.0.1:9/devtools/browser/x',
      account: { provider: 'google', accountKey },
      origins: ORIGINS,
    }),
    withAccountPage: async () => {
      throw new Error('not used');
    },
    state: () => 'connected',
  };
  return { browser, requests };
}

function host(browser: GoogleBrowserPort | null) {
  const started: Array<{ kind: string; key: string }> = [];
  const rows: Array<{ kind: string; message?: string }> = [];
  const ctx = {
    db,
    runs: { controller: () => null, hold: () => undefined, drop: () => undefined },
    connectorStatus: new Map(),
    setStatus: (id: string, status: string, error?: string) => ({ id, status, ...(error ? { error } : {}) }),
    statusChanged: () => undefined,
  };
  return {
    started,
    rows,
    host: {
      ctx: ctx as never,
      browser,
      rowError: (kind: string, message: string) => {
        rows.push({ kind, message });
        return { id: kind, status: 'error', error: message } as never;
      },
      settleRow: (kind: string) => {
        rows.push({ kind });
        return { id: kind, status: 'connected' } as never;
      },
      activate: (_kind: string, key: string) => activateGmail(db, key, 0),
      start: async (kind: string, account: { key: string }) => void started.push({ kind, key: account.key }),
    },
  };
}

const identity = { provider: 'google' as const, accountKey: KEY, label: KEY, tenant: null };
/** A new account's four apps start together (D13). */
const FOUR_APPS = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'].map((kind) => ({ kind, key: KEY }));

describe('Gmail Connect through the browser sign-in', () => {
  it('creates the Gmail account from the identity, with state connected and no token file', async () => {
    const { browser, requests } = port({ kind: 'signed-in', identity });
    const h = host(browser);
    await new GoogleSignIn(h.host as never).connect('gmail');
    expect(requests).toEqual([{ provider: 'google', mode: 'connect', signal: expect.any(AbortSignal) }]);
    const account = googleSourceAccounts(db, KEY).gmail!;
    expect(getSourceConnection(db, account.id).enabled).toBe(1);
    expect(h.started).toEqual(FOUR_APPS);
    expect(db.prepare('SELECT state FROM browser_accounts WHERE account_key=?').get(KEY)).toEqual({
      state: 'connected',
    });
    const state = join(userData, 'connector-state');
    expect(existsSync(join(state, 'google-accounts'))).toBe(false);
    expect(existsSync(state) ? readdirSync(state).filter((f) => /token/i.test(f)) : []).toEqual([]);
  });

  it('reconnects the named account and refuses another identity', async () => {
    activateGmail(db, KEY, 0);
    const { browser, requests } = port({
      kind: 'wrong-account',
      identity: { ...identity, accountKey: 'bo@example.com', label: 'bo@example.com' },
    });
    const h = host(browser);
    // The account block's Reconnect sends `googlePermissions` (useGoogleActions).
    const state = await new GoogleSignIn(h.host as never).connect('gmail', {
      accountKey: KEY,
      googlePermissions: true,
    });
    expect(requests).toEqual([
      {
        provider: 'google',
        mode: 'reconnect',
        expected: { provider: 'google', accountKey: KEY },
        signal: expect.any(AbortSignal),
      },
    ]);
    // The connect block states the outcome `wrong-account` (clarify-source-connection-settings D2). The row says nothing.
    expect(state.error).toBeUndefined();
    expect(h.started).toEqual([]);
  });

  // Value: protects=a sign-in result is said once, by the connect block from the sign-in progress; fails_when=Connect
  // writes its own sentence for a result into the connector error; why_new=clarify-source-connection-settings task 2.6
  it('writes no error text for a sign-in result, and the progress holds the outcome (D2)', async () => {
    const other = { ...identity, accountKey: 'bo@example.com', label: 'bo@example.com' };
    const results: Array<[Awaited<ReturnType<GoogleBrowserPort['signIn']>>, string]> = [
      [{ kind: 'closed' }, 'nobody-signed-in'],
      [{ kind: 'unavailable', reason: 'not-installed' }, 'browser-missing'],
      [{ kind: 'busy' }, 'busy'],
      [{ kind: 'limit', connectedLabel: 'bo@example.com' }, 'limit'],
      [{ kind: 'already-connected', identity: other }, 'already-connected'],
      [{ kind: 'several-signed-in', identities: [identity, other] }, 'several-signed-in'],
    ];
    for (const [result, outcome] of results) {
      const h = host(port(result).browser);
      const state = await new GoogleSignIn(h.host as never).connect('gmail');
      expect(state.error).toBeUndefined();
      expect(h.rows.every((r) => r.message === undefined)).toBe(true);
      expect(browserSignInOutcome(result)).toBe(outcome);
    }
    expect(googleSourceAccounts(db, KEY).gmail).toBeUndefined();
  });

  it('writes no error text when the sign-in throws: the progress holds `failed`', async () => {
    const { browser } = port({ kind: 'closed' });
    const h = host({
      ...browser,
      signIn: async () => {
        throw new Error('page text');
      },
    });
    const state = await new GoogleSignIn(h.host as never).connect('gmail');
    expect(state.error).toBeUndefined();
    expect(h.rows.every((r) => r.message === undefined)).toBe(true);
  });

  it('starts the apps of a named account that Brief does not hold yet, as for a new account (D13)', async () => {
    const { browser, requests } = port({ kind: 'signed-in', identity });
    const h = host({ ...browser, state: () => null });
    await new GoogleSignIn(h.host as never).connect('gmail', { accountKey: KEY });
    expect(requests).toEqual([
      {
        provider: 'google',
        mode: 'reconnect',
        expected: { provider: 'google', accountKey: KEY },
        signal: expect.any(AbortSignal),
      },
    ]);
    expect(h.started).toEqual(FOUR_APPS);
  });

  // Value: protects=Connect of 1 account that the user chose among several signed-in sessions binds it with no window
  // and starts its apps as for a new account; fails_when=it opens a window or starts nothing; why_new=first real app
  // import 2026-12-06 (several-signed-in had no choice in Settings); seam=none
  it('connects a signed-in session that the user chose in Settings, with no window, as a new account', async () => {
    const { browser, requests } = port({ kind: 'signed-in', identity });
    const h = host({ ...browser, state: () => null });
    await new GoogleSignIn(h.host as never).connect('gmail', { accountKey: KEY, chooseSignedIn: true });
    expect(requests).toEqual([
      {
        provider: 'google',
        mode: 'choose',
        expected: { provider: 'google', accountKey: KEY },
        signal: expect.any(AbortSignal),
      },
    ]);
    expect(h.started).toEqual(FOUR_APPS);
  });

  it('adds no account when several signed-in accounts are not connected (D3)', async () => {
    const other = { ...identity, accountKey: 'bo@example.com', label: 'bo@example.com' };
    const h = host(port({ kind: 'several-signed-in', identities: [identity, other] }).browser);
    await new GoogleSignIn(h.host as never).connect('gmail');
    expect(googleSourceAccounts(db, KEY).gmail).toBeUndefined();
    expect(h.started).toEqual([]);
  });
});

describe('Gmail runs on the browser path', () => {
  const sourceAccount = () => {
    const account = activateGmail(db, KEY, 0);
    return { account: { id: account.id, account_key: KEY } as never, generation: account.generation };
  };
  const ports = (overrides: Record<string, unknown> = {}) => {
    const specs: unknown[] = [];
    return {
      specs,
      ports: {
        credential: () => null,
        hasScope: () => false,
        backfill: async (spec: unknown) => (
          specs.push(spec),
          { batchesProcessed: 0, contentSeen: 0, contactsSeen: 0, durationMs: 0 }
        ),
        revoked: () => undefined,
        gmailPaths: () => ({ gogBinaryPath: '/gog', gogHome: '/home' }),
        gmailWindowDays: () => 30,
        workDomains: () => [],
        fixture: () => false,
        browser: async () => ({
          endpoint: 'ws://x',
          account: { provider: 'google' as const, accountKey: KEY },
          origins: ORIGINS,
        }),
        ...overrides,
      },
    };
  };

  it('a scheduled check builds the spec with the browser session and without a token', async () => {
    const { account, generation } = sourceAccount();
    const p = ports();
    const result = await dispatchGoogleSync(
      'gmail',
      account,
      generation,
      p.ports as never,
      new AbortController().signal,
    );
    expect(result.state).toBe('completed');
    expect(p.specs).toHaveLength(1);
    const spec = p.specs[0] as Record<string, unknown>;
    expect(spec).toMatchObject({
      kind: 'gmail',
      step: 'metadata',
      backfillDays: 30,
      browser: { account: { provider: 'google', accountKey: KEY } },
    });
    expect(spec.tokens).toBeUndefined();
    expect(spec.credentials).toBeUndefined();
  });

  it('a scheduled check of an account that needs sign-in waits for Reconnect', async () => {
    const { account, generation } = sourceAccount();
    const p = ports({ browser: async () => ({ blocked: 'reconnect-required' }) });
    const result = await dispatchGoogleSync(
      'gmail',
      account,
      generation,
      p.ports as never,
      new AbortController().signal,
    );
    expect(result).toMatchObject({ state: 'blocked', reason: 'reconnect-required', errorCode: 'sign-in-needed' });
    expect(p.specs).toEqual([]);
  });

  it('shows the browser state of the account on its Gmail row', () => {
    finishGmailImport(db, activateGmail(db, KEY, 0).id);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'sign-in-needed', 1);
    const status = new GoogleAccountRows({ db } as never);
    expect(status.accountRows('gmail')).toMatchObject([{ key: KEY, state: 'sign-in-needed' }]);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 2);
    expect(status.accountRows('gmail')).toMatchObject([{ key: KEY, state: 'connected' }]);
  });

  it('shows importing on a connected account until its first walk is complete, between runs too', () => {
    const gmail = activateGmail(db, KEY, 0);
    const drive = activateGoogleDrive(db, KEY);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
    // No run holds the account: the boot run ended (a yield or its cap) with the walk still open.
    const status = new GoogleAccountRows({ db } as never);
    expect(status.accountRows('gmail')).toMatchObject([{ key: KEY, state: 'importing' }]);
    expect(status.accountRows('google-drive')).toMatchObject([{ key: KEY, state: 'importing' }]);
    finishGmailImport(db, gmail.id);
    advanceGoogleDriveCorpus(db, drive.id, 1);
    completeGoogleDriveCheck(db, drive.id, Date.now());
    expect(status.accountRows('gmail')).toMatchObject([{ key: KEY, state: 'connected' }]);
    expect(status.accountRows('google-drive')).toMatchObject([{ key: KEY, state: 'connected' }]);
    // A state that is not `connected` still shows while a walk is open.
    activateGmail(db, KEY, 0);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'needs-update', 2);
    expect(status.accountRows('gmail')).toMatchObject([{ key: KEY, state: 'needs-update' }]);
  });

  // Value: protects=a lost session or a changed web app ends the Gmail run with no row text and no page detail in the
  // log (make-source-imports-resilient 4.4, D7); fails_when=the failure keeps a note in memory or logs page text;
  // why_new=the Gmail failure mapper is gone; seam=none
  it('ends a browser failure with no row text of its own, and logs no page detail', () => {
    let behavior: GoogleSourceBehavior | undefined;
    const mark = vi.fn();
    const shared = {
      register: (_kind: string, next: GoogleSourceBehavior) => void (behavior = next),
      quiesce: () => async () => undefined,
      mark,
      ctx: { db: undefined },
    } as unknown as GoogleShared;
    createGmailSource(shared);
    const lost = Object.assign(new BrowserSignInNeededError(), { detail: 'Cookie: SID=secret-value' });
    const changed = new BrowserNeedsUpdateError('gmail.list');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      for (const failure of [lost, changed]) behavior!.failure(shared, KEY, failure);
      expect(mark.mock.calls).toEqual([
        ['gmail', KEY, null],
        ['gmail', KEY, null],
      ]);
      expect(JSON.stringify(error.mock.calls)).not.toMatch(/secret-value|SID=/);
    } finally {
      error.mockRestore();
    }
  });
});

// Value: protects=Settings hears of the end of a first Gmail walk after the walk is recorded, so the row stops reading
// "Importing now…" with an old count; fails_when=the status notice goes out before the walk is complete, or a scheduled
// check that completes the walk sends none; why_new=e2e settings-import-progress 2026-12-07 (the row kept "Importing
// now… · 51 messages" while main held 104 and read connected); seam=GoogleAccountRuns with a fake run host
describe('the Gmail row after the first walk completes', () => {
  function runHost(finish: (accountId: string) => void) {
    const seen: string[] = [];
    const rowState = () => new GoogleAccountRows({ db } as never).accountRows('gmail')[0]?.state ?? 'none';
    const ctx = {
      db,
      runs: {
        running: () => null,
        hold: () => undefined,
        drop: () => undefined,
        track: (_key: string, run: Promise<void>) => run,
      },
      scheduledAborts: new Map(),
      scheduledSettlements: new Map(),
      backfill: async () => ({ batchesProcessed: 1, contentSeen: 104, contactsSeen: 0, durationMs: 0 }),
      statusChanged: () => void seen.push(rowState()),
    };
    const behavior = {
      activate: () => null,
      run: async () => ({ batchesProcessed: 1, contentSeen: 104, contactsSeen: 0, durationMs: 0 }),
      completed: (_self: unknown, _db: unknown, account: { id: string }) => finish(account.id),
      scheduled: (_self: unknown, _db: unknown, account: { id: string }) => finish(account.id),
      failure: () => undefined,
    };
    const runs = new GoogleAccountRuns({
      ctx: ctx as never,
      browser: port({ kind: 'closed' }).browser,
      behavior: () => behavior as never,
      // The coordinator's mark: the row settles and Settings hears of it.
      mark: () => ctx.statusChanged(),
      rowError: () => ({}) as never,
      settleRow: () => ({}) as never,
      self: {} as never,
    });
    return { runs, seen };
  }

  it('sends the status notice after a first import run records the walk complete', async () => {
    const gmail = activateGmail(db, KEY, 0);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
    const { runs, seen } = runHost((id) => finishGmailImport(db, id));
    await runs.start('gmail', { id: gmail.id, key: KEY, generation: gmail.generation });
    expect(seen.at(-1)).toBe('connected');
  });

  it('sends the status notice when a scheduled check completes the first walk', async () => {
    const gmail = activateGmail(db, KEY, 0);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
    const { runs, seen } = runHost((id) => finishGmailImport(db, id));
    await runs.runScheduledGoogleSource(gmail.id, gmail.generation, 'gmail', 'gmail:check');
    expect(seen).toEqual(['connected']);
  });

  it('sends no status notice for a routine check of a caught-up account', async () => {
    const gmail = activateGmail(db, KEY, 0);
    finishGmailImport(db, gmail.id);
    setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
    const { runs, seen } = runHost(() => undefined);
    await runs.runScheduledGoogleSource(gmail.id, gmail.generation, 'gmail', 'gmail:check');
    expect(seen).toEqual([]);
  });
});

describe('Gmail compose writer on the browser path (task 5.2)', () => {
  it('builds the browser writer, which runs each write in the account page and refuses an account that needs sign-in', async () => {
    const { buildGmailWriter, setGoogleBrowserPort } = await import('./browserGmail');
    const { GmailWriteNotStartedError } = await import('../../../connectors/gmail/draft-writer');
    let state: 'connected' | 'sign-in-needed' = 'sign-in-needed';
    const pages: string[] = [];
    setGoogleBrowserPort({
      signIn: async () => ({ kind: 'closed' }),
      spec: async () => {
        throw new Error('not used');
      },
      withAccountPage: async (accountKey) => {
        pages.push(accountKey);
        return { draftId: 'r1', messageId: 'm1', threadId: 't1' } as never;
      },
      state: () => state,
    });
    try {
      const writer = buildGmailWriter(KEY, new AbortController().signal);
      const fields = { to: [], cc: [], bcc: [], subject: 's', body: 'b' };
      const refused = await writer.createDraft(fields).catch((e: unknown) => e);
      expect(refused).toBeInstanceOf(GmailWriteNotStartedError);
      expect((refused as InstanceType<typeof GmailWriteNotStartedError>).code).toBe('reconnect-needed');
      expect(pages).toEqual([]);
      state = 'connected';
      expect(await writer.createDraft(fields)).toEqual({ draftId: 'r1', messageId: 'm1', threadId: 't1' });
      expect(pages).toEqual([KEY]);
    } finally {
      setGoogleBrowserPort(null);
    }
  });
});
