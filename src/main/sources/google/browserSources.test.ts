/**
 * A Google sign-in connects four sources (add-browser-session-sources D13, task 6.6): Gmail, Google Calendar, Google
 * Contacts and Google Drive start together, Disconnect Drive stops Drive alone, and a Drive off by the user's choice
 * stays off after Reconnect, Sign in again and Repair sign-ins until Connect on its row. The browser port is a fake;
 * Google's token store must never be reached.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const userData = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs');
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const { join } = require('node:path') as typeof import('node:path');
  return mkdtempSync(join(tmpdir(), 'brief-google-browser-userdata-'));
});
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getLocaleCountryCode: () => 'US' },
  BrowserWindow: { getAllWindows: () => [] },
  shell: { openExternal: vi.fn(async () => undefined) },
  safeStorage: { isEncryptionAvailable: () => true },
}));
const { open } = await import('../../../db');
const { activateGmail } = await import('../../../db/gmail/gmailAccounts');
const { activateGoogleCalendar } = await import('../../../db/google/googleCalendarAccounts');
const { activateGoogleContacts } = await import('../../../db/google/googleContactsAccounts');
const { activateGoogleDrive } = await import('../../../db/google/googleDriveAccounts');
const { getSourceConnection, setSourceEnabled } = await import('../../../db/source/sourceAccounts');
const { googleSourceAccounts } = await import('../../../db/google/googleAccounts');
const { setBrowserAccountState } = await import('../../../db/browser/browserAccounts');
const { browserAccountsToRelease } = await import('../../browser-session/disconnect');
const { GoogleSignIn } = await import('./signIn');
type Db = import('../../../db').Db;
type GoogleBrowserPort = import('./browserGmail').GoogleBrowserPort;
type GoogleSource = import('../../../db/google/googleAccounts').GoogleSource;
type BrowserAccountState = import('../../../shared/web/browserSession').BrowserAccountState;

const KEY = 'ana@example.com';
const ALL = ['gmail', 'google-calendar', 'google-contacts', 'google-drive'];
let dir: string;
let db: Db;
let state: BrowserAccountState;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-google-browser-db-'));
  db = open(join(dir, 'brief.db'));
  state = 'connected';
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const identity = { provider: 'google' as const, accountKey: KEY, label: KEY, tenant: null };

function harness() {
  const requests: unknown[] = [];
  const started: string[] = [];
  const browser: GoogleBrowserPort = {
    signIn: async (request) => {
      requests.push(request);
      state = 'connected';
      setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, 'connected', 1);
      return { kind: 'signed-in', identity };
    },
    spec: async () => {
      throw new Error('not used');
    },
    withAccountPage: async () => {
      throw new Error('not used');
    },
    state: () => state,
  };
  const activate = (kind: GoogleSource, key: string) => {
    switch (kind) {
      case 'gmail':
        return activateGmail(db, key, 0);
      case 'google-calendar':
        return activateGoogleCalendar(db, key);
      case 'google-contacts':
        return activateGoogleContacts(db, key);
      case 'google-drive':
        return activateGoogleDrive(db, key);
    }
  };
  const host = {
    ctx: {
      db,
      runs: { controller: () => null, hold: () => undefined, drop: () => undefined },
      connectorStatus: new Map(),
      setStatus: (id: string, status: string) => ({ id, status }),
      statusChanged: () => undefined,
    },
    browser,
    rowError: (kind: string, message: string) => ({ id: kind, status: 'error', error: message }) as never,
    settleRow: (kind: string) => ({ id: kind, status: 'connected' }) as never,
    activate: (kind: GoogleSource, key: string) => {
      const account = activate(kind, key);
      return { id: account.id, key, generation: account.generation };
    },
    start: async (kind: GoogleSource) => void started.push(kind),
  };
  return { signIn: new GoogleSignIn(host as never), requests, started };
}

const enabled = (): Record<string, boolean> =>
  Object.fromEntries(
    Object.entries(googleSourceAccounts(db, KEY)).map(([kind, account]) => [
      kind,
      getSourceConnection(db, account!.id).enabled === 1,
    ]),
  );

describe('A Google sign-in connects four sources (D13)', () => {
  it('enables and starts Gmail, Calendar, Contacts and Drive with 1 sign-in', async () => {
    const h = harness();
    await h.signIn.connect('gmail');
    expect(h.requests).toEqual([{ provider: 'google', mode: 'connect', signal: expect.any(AbortSignal) }]);
    expect(enabled()).toEqual({ gmail: true, 'google-calendar': true, 'google-contacts': true, 'google-drive': true });
    expect([...h.started].sort()).toEqual([...ALL].sort());
  });

  it('Disconnect Drive stops Drive alone and keeps the Google session for the other apps', async () => {
    const h = harness();
    await h.signIn.connect('gmail');
    // The accepted Disconnect Drive disables only the Drive source account.
    setSourceEnabled(db, googleSourceAccounts(db, KEY)['google-drive']!.id, false);
    expect(enabled()).toEqual({ gmail: true, 'google-calendar': true, 'google-contacts': true, 'google-drive': false });
    expect(browserAccountsToRelease(db, 'google-drive', [KEY])).toEqual([]);
  });

  it("keeps a Drive off by the user's choice off after Reconnect, Sign in again and Repair, until Connect on its row", async () => {
    const h = harness();
    await h.signIn.connect('gmail');
    setSourceEnabled(db, googleSourceAccounts(db, KEY)['google-drive']!.id, false);
    for (const lost of ['sign-in-needed', 'sign-in-again'] as const) {
      state = lost;
      setBrowserAccountState(db, { provider: 'google', accountKey: KEY }, lost, 2);
      h.started.length = 0;
      await h.signIn.connect('gmail', { accountKey: KEY, googlePermissions: true });
      expect(h.requests.at(-1)).toEqual({
        provider: 'google',
        mode: 'reconnect',
        expected: { provider: 'google', accountKey: KEY },
        signal: expect.any(AbortSignal),
      });
      expect([...h.started].sort()).toEqual(['gmail', 'google-calendar', 'google-contacts']);
      expect(enabled()['google-drive']).toBe(false);
    }
    // Repair sign-ins bound the account: its enabled apps resume, Drive stays off.
    h.started.length = 0;
    h.signIn.resumeAccount(KEY);
    expect([...h.started].sort()).toEqual(['gmail', 'google-calendar', 'google-contacts']);
    expect(enabled()['google-drive']).toBe(false);
    // Add Google account as the held account is a sign-in again too.
    h.started.length = 0;
    await h.signIn.connect('gmail');
    expect(enabled()['google-drive']).toBe(false);
    // Connect on the Drive row of the connected account turns Drive on, with no window.
    const before = h.requests.length;
    h.started.length = 0;
    await h.signIn.connect('google-drive', { accountKey: KEY });
    expect(h.requests).toHaveLength(before);
    expect(enabled()['google-drive']).toBe(true);
    expect(h.started).toEqual(['google-drive']);
  });
});

describe('A run that stops for the session (task 6.8)', () => {
  it('shows the account session state, not an error, when the session is lost or no longer connected', async () => {
    const { browserRunStopped } = await import('./browserGmail');
    const { BrowserSignInNeededError } = await import('../../../shared/node/browser-session/errors');
    // Another app of the account found the lost session first: this run's page lease was refused.
    const denied = Object.assign(new Error('lease denied'), { name: 'BrowserLeaseDeniedError' });
    expect(browserRunStopped('gmail', denied, () => 'sign-in-needed')).toBe(true);
    expect(browserRunStopped('google-drive', denied, () => 'connected')).toBe(false);
    expect(browserRunStopped('google-calendar', new BrowserSignInNeededError(), () => 'connected')).toBe(true);
  });
});
