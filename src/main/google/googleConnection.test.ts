import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  GoogleAccountMismatchError,
  GoogleConnection,
  GoogleEncryptionUnavailableError,
  GoogleScopeLossError,
  type AccountVerifier,
  type GoogleConnectionDeps,
} from './googleConnection';
import {
  GOOGLE_SCOPES,
  GOOGLE_SIGN_IN_SCOPES,
  GmailAuthCancelledError,
  GmailAuthTimeoutError,
  GmailAuthRevokedError,
  GmailConsentDeclinedError,
  accountTokenPath,
  credentialBasis,
  identityCipher,
  saveAccountTokens,
  tokenPath,
  type GmailTokens,
} from '../../connectors/gmail/auth';

const BOTH = `${GOOGLE_SCOPES.gmail} ${GOOGLE_SCOPES.calendar}`;
/** What Google returns when every box on its consent screen stays ticked. */
const ALL = GOOGLE_SIGN_IN_SCOPES.join(' ');
const DRIVE_ONLY = `${GOOGLE_SCOPES.drive} openid email`;
const ME = 'me@example.com';
const WORK = 'me@work.com';
const tokens = (refreshToken: string, scope: string): GmailTokens => ({
  accessToken: `at-${refreshToken}`,
  refreshToken,
  expiresAtMs: 9e15,
  refreshTokenExpiresAtMs: null,
  scope,
});

describe('GoogleConnection', () => {
  let dir: string;
  let logs: string[];
  let consents: Array<{ scopes: readonly string[]; loginHint?: string; prompt?: string }>;
  let revoked: string[];
  /** Which address each refresh token belongs to, as Google would verify it. */
  let owners: Map<string, string>;
  let verifiedWith: string[];
  let nextGrant: GmailTokens;
  let encryption: boolean;
  let revokedTokens: Set<string>;
  const verifier =
    (api: string): AccountVerifier =>
    async (t) => {
      verifiedWith.push(api);
      if (revokedTokens.has(t.refreshToken)) throw new GmailAuthRevokedError('invalid_grant');
      return { address: owners.get(t.refreshToken) ?? 'nobody@example.com', tokens: t };
    };
  const deps = (): GoogleConnectionDeps => ({
    stateDir: () => dir,
    cipher: () => (encryption ? identityCipher : null),
    consent: async ({ signal: _signal, ...opts }) => {
      consents.push(opts);
      return nextGrant;
    },
    verify: { identity: verifier('identity'), calendar: verifier('calendar'), gmail: verifier('gmail') },
    fetchImpl: () =>
      (async (_url: string | URL | Request, init?: RequestInit) => {
        revoked.push(String(new URLSearchParams(String(init?.body)).get('token')));
        return new Response('{}', { status: 200 });
      }) as typeof fetch,
    log: (line) => logs.push(line),
  });
  const connection = () => new GoogleConnection(deps());
  const store = (key: string, t: GmailTokens) => saveAccountTokens(dir, identityCipher, key, t);
  const stored = (key: string) => readFileSync(accountTokenPath(dir, key), 'utf8');
  const writeLegacy = (t: GmailTokens) => writeFileSync(tokenPath(dir), JSON.stringify({ version: 1, ...t }));
  const signal = () => new AbortController().signal;
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-google-'));
    logs = [];
    consents = [];
    revoked = [];
    verifiedWith = [];
    encryption = true;
    revokedTokens = new Set();
    owners = new Map([
      ['r-me', 'Me@Example.com'],
      ['r-me-2', ME],
      ['r-work', WORK],
      ['r-work-2', WORK],
      ['r-other', 'other@example.com'],
    ]);
    nextGrant = tokens('r-me', BOTH);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  describe('bundled permission review', () => {
    it('requires an actual review of an older fully granted credential and remembers it across restart and refresh', async () => {
      store(ME, tokens('r-me', ALL));
      store(WORK, tokens('r-work', ALL));
      const other = stored(WORK);
      const c = connection();
      expect(c.needsConsentReview(ME)).toBe(true);
      await c.ensureScope(ME, 'gmail', signal());
      expect(consents).toEqual([]);
      expect(c.needsConsentReview(ME)).toBe(true);
      nextGrant = tokens('r-me-2', ALL);
      await c.ensurePermissions(ME, signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, loginHint: ME }]);
      expect(connection().needsConsentReview(ME)).toBe(false);
      expect(connection().needsConsentReview(WORK)).toBe(true);
      expect(stored(WORK)).toBe(other);
      expect(
        c.acceptRefresh({
          key: ME,
          current: true,
          basis: credentialBasis(nextGrant),
          tokens: { ...nextGrant, accessToken: 'new' },
        }),
      ).toBe(true);
      expect(connection().needsConsentReview(ME)).toBe(false);
      expect(revoked).toEqual([]);
    });

    it('refresh and legacy adoption never mark an old credential reviewed', () => {
      store(ME, tokens('r-me', ALL));
      const c = connection();
      expect(
        c.acceptRefresh({
          key: ME,
          current: true,
          basis: credentialBasis(tokens('r-me', ALL)),
          tokens: tokens('r-me', ALL),
        }),
      ).toBe(true);
      expect(c.needsConsentReview(ME)).toBe(true);
      writeLegacy(tokens('r-work', BOTH));
      c.adoptLegacyAs(WORK);
      expect(c.needsConsentReview(WORK)).toBe(true);
      expect(c.needsConsentReview('absent@example.com')).toBe(false);
    });

    it('accepts a partial reviewed grant without star sync and keeps reading and compose', async () => {
      store(ME, tokens('r-me', ALL));
      nextGrant = tokens('r-me-2', GOOGLE_SIGN_IN_SCOPES.filter((s) => s !== GOOGLE_SCOPES.gmailModify).join(' '));
      await connection().ensurePermissions(ME, signal());
      expect(connection().needsConsentReview(ME)).toBe(false);
      expect(connection().granted(ME).has('gmailModify')).toBe(false);
      expect(connection().granted(ME).has('gmailCompose')).toBe(true);
    });

    it('keeps review pending after cancellation, wrong identity and protected scope loss', async () => {
      store(ME, tokens('r-me', ALL));
      const before = stored(ME);
      const c = new GoogleConnection({
        ...deps(),
        consent: async () => {
          throw new GmailAuthCancelledError();
        },
      });
      await expect(c.ensurePermissions(ME, signal())).rejects.toBeInstanceOf(GmailAuthCancelledError);
      nextGrant = tokens('r-work', ALL);
      await expect(connection().ensurePermissions(ME, signal())).rejects.toBeInstanceOf(GoogleAccountMismatchError);
      nextGrant = tokens('r-me-2', GOOGLE_SCOPES.gmail);
      await expect(connection().ensurePermissions(ME, signal())).rejects.toBeInstanceOf(GoogleScopeLossError);
      expect(stored(ME)).toBe(before);
      expect(connection().needsConsentReview(ME)).toBe(true);
    });

    it('new accounts complete review with their first accepted consent', async () => {
      nextGrant = tokens('r-me', ALL);
      await connection().addAccount(signal());
      expect(connection().needsConsentReview(ME)).toBe(false);
    });

    it('timeout and a failed encrypted save leave review pending and the old credential intact', async () => {
      store(ME, tokens('r-me', ALL));
      const before = stored(ME);
      const timeout = new GoogleConnection({
        ...deps(),
        consent: async () => {
          throw new GmailAuthTimeoutError();
        },
      });
      await expect(timeout.ensurePermissions(ME, signal())).rejects.toBeInstanceOf(GmailAuthTimeoutError);
      nextGrant = tokens('r-me-2', ALL);
      const cannotSave = new GoogleConnection({
        ...deps(),
        cipher: () => ({
          ...identityCipher,
          encrypt: () => {
            throw new Error('storage-unavailable');
          },
        }),
      });
      await expect(cannotSave.ensurePermissions(ME, signal())).rejects.toThrow('storage-unavailable');
      expect(stored(ME)).toBe(before);
      expect(connection().needsConsentReview(ME)).toBe(true);
    });

    it('verification refresh preserves review and a stale worker cannot overwrite accepted consent', async () => {
      store(ME, tokens('r-me', ALL));
      const oldBasis = credentialBasis(tokens('r-me', ALL));
      nextGrant = tokens('r-me-2', ALL);
      await connection().ensurePermissions(ME, signal());
      const c = new GoogleConnection({
        ...deps(),
        verify: {
          ...deps().verify,
          identity: async (t) => ({ address: ME, tokens: { ...t, accessToken: 'verified-refresh' } }),
        },
      });
      await c.ensureScope(ME, 'gmail', signal());
      expect(c.load(ME)?.accessToken).toBe('verified-refresh');
      expect(c.needsConsentReview(ME)).toBe(false);
      expect(c.acceptRefresh({ key: ME, current: true, basis: oldBasis, tokens: tokens('r-me', ALL) })).toBe(false);
      expect(connection().needsConsentReview(ME)).toBe(false);
    });

    it.each(['cancelled', 'no-scopes'] as const)(
      'never revokes a held account on a late %s consent with a rotated token',
      async (outcome) => {
        store(ME, tokens('r-me', ALL));
        const before = stored(ME);
        const abort = new AbortController();
        const c = new GoogleConnection({
          ...deps(),
          consent: async () => {
            if (outcome === 'cancelled') abort.abort();
            return tokens('r-me-2', outcome === 'no-scopes' ? 'openid email' : ALL);
          },
        });
        await expect(c.ensurePermissions(ME, abort.signal)).rejects.toBeInstanceOf(
          outcome === 'cancelled' ? GmailAuthCancelledError : GmailConsentDeclinedError,
        );
        await settle();
        expect(revoked).toEqual([]);
        expect(stored(ME)).toBe(before);
        expect(c.needsConsentReview(ME)).toBe(true);
      },
    );
  });

  describe('Add Google account', () => {
    it('asks for every service, Drive included, in one consent', async () => {
      nextGrant = tokens('r-me', ALL);
      const result = await connection().addAccount(signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, prompt: 'select_account consent' }]);
      // Every account permission is requested in the same consent.
      const { gmailModify: _starSync, ...signIn } = GOOGLE_SCOPES;
      expect(GOOGLE_SIGN_IN_SCOPES).toEqual(expect.arrayContaining(Object.values(signIn)));
      expect(GOOGLE_SIGN_IN_SCOPES).toContain(GOOGLE_SCOPES.gmailModify);
      expect([...result.granted].sort()).toEqual([
        'calendar',
        'contacts',
        'drive',
        'gmail',
        'gmailCompose',
        'gmailModify',
      ]);
      expect(result).toMatchObject({ fresh: true, asked: true });
    });

    it('reconnects a Drive-only account through Add Google account without losing Drive', async () => {
      store(ME, tokens('r-me', DRIVE_ONLY));
      nextGrant = tokens('r-me-2', ALL);
      const result = await connection().addAccount(signal());
      expect(result).toMatchObject({ account: ME, fresh: false, asked: true });
      expect(connection().granted(ME)).toEqual(
        new Set(['gmail', 'calendar', 'contacts', 'drive', 'gmailCompose', 'gmailModify']),
      );
    });

    it('shows the account chooser, verifies, and saves a new account as fresh', async () => {
      const result = await connection().addAccount(signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, prompt: 'select_account consent' }]);
      expect(result).toMatchObject({ account: ME, fresh: true });
      expect([...result.granted].sort()).toEqual(['calendar', 'gmail']);
      expect(verifiedWith).toEqual(['calendar']);
      expect(connection().load(ME)?.refreshToken).toBe('r-me');
    });

    it('adds a second account beside the first, leaving the first credential byte for byte', async () => {
      store(ME, tokens('r-me', BOTH));
      const before = stored(ME);
      nextGrant = tokens('r-work', BOTH);
      const result = await connection().addAccount(signal());
      expect(result).toMatchObject({ account: WORK, fresh: true });
      expect(stored(ME)).toBe(before);
      expect(connection().load(WORK)?.refreshToken).toBe('r-work');
      expect(revoked).toEqual([]);
    });

    it('treats an account Brief already holds as a reconnect, never a second account', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      nextGrant = tokens('r-me-2', BOTH);
      const result = await connection().addAccount(signal());
      expect(result).toMatchObject({ account: ME, fresh: false });
      expect(connection().load(ME)?.refreshToken).toBe('r-me-2');
    });

    it('keeps the held credential when the new grant for that account loses a scope', async () => {
      store(ME, tokens('r-me', BOTH));
      const before = stored(ME);
      nextGrant = tokens('r-me-2', GOOGLE_SCOPES.gmail);
      await expect(connection().addAccount(signal())).rejects.toBeInstanceOf(GoogleScopeLossError);
      expect(stored(ME)).toBe(before);
    });

    it('revokes and stores nothing when every scope is declined or the add was cancelled', async () => {
      nextGrant = tokens('r-work', 'openid');
      await expect(connection().addAccount(signal())).rejects.toBeInstanceOf(GmailConsentDeclinedError);
      const abort = new AbortController();
      const c = new GoogleConnection({
        ...deps(),
        consent: async () => {
          abort.abort();
          return tokens('r-work', BOTH);
        },
      });
      await expect(c.addAccount(abort.signal)).rejects.toBeInstanceOf(GmailAuthCancelledError);
      expect(connection().exists(WORK)).toBe(false);
      await settle();
      expect(revoked).toEqual(['r-work', 'r-work']);
    });

    it('refuses an account whose Disconnect is pending, after verification', async () => {
      nextGrant = tokens('r-work', BOTH);
      await expect(connection().addAccount(signal(), (key) => key !== WORK)).rejects.toBeInstanceOf(
        GmailAuthCancelledError,
      );
      expect(connection().exists(WORK)).toBe(false);
    });

    it('reports a pending consent while the browser is open', async () => {
      let finish: ((t: GmailTokens) => void) | undefined;
      const c = new GoogleConnection({
        ...deps(),
        consent: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      });
      expect(c.signInPending()).toBe(false);
      const pending = c.addAccount(signal());
      await settle();
      expect(c.signInPending()).toBe(true);
      finish!(tokens('r-work', BOTH));
      await pending;
      expect(c.signInPending()).toBe(false);
    });
  });

  describe('ensureScope for one account', () => {
    it('Grant access to all asks for every service and adds Drive to a Gmail grant', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      const before = stored(ME);
      expect(connection().granted(ME).has('drive')).toBe(false);
      nextGrant = tokens('r-me-2', ALL);
      const result = await connection().ensureScope(ME, 'drive', signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, loginHint: ME }]);
      expect(result).toMatchObject({ fresh: false, asked: true });
      expect([...result.granted].sort()).toEqual([
        'calendar',
        'contacts',
        'drive',
        'gmail',
        'gmailCompose',
        'gmailModify',
      ]);
      expect(stored(ME)).not.toBe(before);
    });

    // Regression (2026-10-11): an account whose Drive was connected first held
    // a Drive-only credential; Reconnect on Gmail asked Google for Gmail,
    // Calendar and Contacts without Drive, so every grant "lost" Drive and was
    // refused with GoogleScopeLossError.
    it('reconnecting Gmail on a Drive-only account asks for Drive again and keeps it', async () => {
      store(ME, tokens('r-me', DRIVE_ONLY));
      nextGrant = tokens('r-me-2', ALL);
      const result = await connection().ensureScope(ME, 'gmail', signal());
      expect(consents[0]?.scopes).toContain(GOOGLE_SCOPES.drive);
      expect([...result.granted].sort()).toEqual([
        'calendar',
        'contacts',
        'drive',
        'gmail',
        'gmailCompose',
        'gmailModify',
      ]);
      expect(connection().granted(ME)).toEqual(
        new Set(['gmail', 'calendar', 'contacts', 'drive', 'gmailCompose', 'gmailModify']),
      );
    });

    it('saves a grant that keeps every held service even when the named one is declined', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      nextGrant = tokens('r-me-2', `${GOOGLE_SCOPES.gmail} ${GOOGLE_SCOPES.calendar} openid email`);
      const result = await connection().ensureScope(ME, 'drive', signal());
      expect([...result.granted].sort()).toEqual(['calendar', 'gmail']);
      expect(connection().granted(ME)).toEqual(new Set(['gmail', 'calendar']));
    });

    it('keeps the old grant when the wrong account is selected', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      const before = stored(ME);
      nextGrant = tokens('r-other', ALL);
      await expect(connection().ensureScope(ME, 'drive', signal())).rejects.toBeInstanceOf(GoogleAccountMismatchError);
      expect(stored(ME)).toBe(before);
    });

    it('refuses a grant that drops a held service and names it', async () => {
      store(ME, tokens('r-me', `${GOOGLE_SCOPES.gmail} ${GOOGLE_SCOPES.drive}`));
      const before = stored(ME);
      nextGrant = tokens('r-me-2', DRIVE_ONLY);
      const error = await connection()
        .ensureScope(ME, 'calendar', signal())
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(GoogleScopeLossError);
      expect((error as GoogleScopeLossError).missing).toEqual(['gmail']);
      expect((error as Error).message).toMatch(/^Google did not grant Gmail, which this account already shares/);
      expect(stored(ME)).toBe(before);
    });

    it('Enable sending on a read-only credential asks for every service for that account and stores the wider grant', async () => {
      const readOnly = GOOGLE_SIGN_IN_SCOPES.filter((s) => s !== GOOGLE_SCOPES.gmailCompose).join(' ');
      store(ME, tokens('r-me', readOnly));
      expect(connection().granted(ME).has('gmailCompose')).toBe(false);
      nextGrant = tokens('r-me-2', ALL);
      const result = await connection().ensureScope(ME, 'gmailCompose', signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, loginHint: ME }]);
      expect(consents[0]?.scopes).toContain('https://www.googleapis.com/auth/gmail.compose');
      expect(result).toMatchObject({ account: ME, fresh: false, asked: true });
      expect(connection().granted(ME)).toEqual(
        new Set(['gmail', 'calendar', 'contacts', 'drive', 'gmailCompose', 'gmailModify']),
      );
      expect(connection().load(ME)?.refreshToken).toBe('r-me-2');
    });

    it('missing star permission is granted with all account permissions, leaving read and compose', async () => {
      store(ME, tokens('r-me', GOOGLE_SIGN_IN_SCOPES.filter((s) => s !== GOOGLE_SCOPES.gmailModify).join(' ')));
      nextGrant = tokens('r-me-2', `${ALL} ${GOOGLE_SCOPES.gmailModify}`);
      const result = await connection().ensureScope(ME, 'gmailModify', signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, loginHint: ME }]);
      expect(result).toMatchObject({ account: ME, fresh: false, asked: true });
      expect(connection().granted(ME)).toEqual(
        new Set(['gmail', 'calendar', 'contacts', 'drive', 'gmailCompose', 'gmailModify']),
      );
      // Already held: nothing is asked again.
      consents = [];
      await connection().ensureScope(ME, 'gmailModify', signal());
      expect(consents).toEqual([]);
    });

    it('a later consent for an account holding star sync asks for gmail.modify again, so it is not lost', async () => {
      store(ME, tokens('r-me', `${BOTH} ${GOOGLE_SCOPES.gmailModify}`));
      nextGrant = tokens('r-me-2', `${ALL} ${GOOGLE_SCOPES.gmailModify}`);
      await connection().ensureScope(ME, 'drive', signal());
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, loginHint: ME }]);
      expect(connection().granted(ME).has('gmailModify')).toBe(true);
    });

    it('a consent that withholds only star sync is saved: stars go Not synced, reading and sending go on', async () => {
      store(ME, tokens('r-me', `${ALL} ${GOOGLE_SCOPES.gmailModify}`));
      nextGrant = tokens('r-me-2', GOOGLE_SIGN_IN_SCOPES.filter((s) => s !== GOOGLE_SCOPES.gmailModify).join(' '));
      const result = await connection().addAccount(signal());
      expect(result).toMatchObject({ account: ME, fresh: false });
      expect(connection().granted(ME).has('gmailModify')).toBe(false);
      expect(connection().granted(ME).has('gmailCompose')).toBe(true);
    });

    it('refuses a reconnect that withholds compose from an account that holds it, naming Gmail sending', async () => {
      store(ME, tokens('r-me', ALL));
      const before = stored(ME);
      nextGrant = tokens('r-me-2', GOOGLE_SIGN_IN_SCOPES.filter((s) => s !== GOOGLE_SCOPES.gmailCompose).join(' '));
      const error = await connection()
        .addAccount(signal())
        .catch((e: unknown) => e);
      expect(consents).toEqual([{ scopes: GOOGLE_SIGN_IN_SCOPES, prompt: 'select_account consent' }]);
      expect(error).toBeInstanceOf(GoogleScopeLossError);
      expect((error as GoogleScopeLossError).missing).toEqual(['gmailCompose']);
      expect((error as Error).message).toMatch(
        /^Google did not grant Gmail sending, which this account already shares/,
      );
      expect(stored(ME)).toBe(before);
    });
    it('asks for the named account with a login hint, and rejects another account without touching any credential', async () => {
      store(ME, tokens('r-me', BOTH));
      store(WORK, tokens('r-work', GOOGLE_SCOPES.gmail));
      const me = stored(ME),
        work = stored(WORK);
      nextGrant = tokens('r-me-2', BOTH);
      await expect(connection().ensureScope(WORK, 'calendar', signal())).rejects.toBeInstanceOf(
        GoogleAccountMismatchError,
      );
      expect(consents[0]?.loginHint).toBe(WORK);
      expect(consents[0]?.prompt).toBeUndefined();
      expect([stored(ME), stored(WORK)]).toEqual([me, work]);
      await settle();
      expect(revoked).toEqual([]);
    });

    it('adds Calendar to the second account only', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      store(WORK, tokens('r-work', GOOGLE_SCOPES.gmail));
      const me = stored(ME);
      nextGrant = tokens('r-work-2', BOTH);
      const result = await connection().ensureScope(WORK, 'calendar', signal());
      expect(result).toMatchObject({ account: WORK, fresh: false });
      expect(connection().granted(WORK)).toEqual(new Set(['gmail', 'calendar']));
      expect(stored(ME)).toBe(me);
    });

    it('rejects a different account while adding a scope, revokes the new grant and changes nothing', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      const before = stored(ME);
      nextGrant = tokens('r-other', BOTH);
      await expect(connection().ensureScope(ME, 'calendar', signal())).rejects.toBeInstanceOf(
        GoogleAccountMismatchError,
      );
      expect(stored(ME)).toBe(before);
      await settle();
      expect(revoked).toEqual(['r-other']);
    });

    it('asks nothing when the credential already holds the scope', async () => {
      store(ME, tokens('r-me', BOTH));
      const result = await connection().ensureScope(ME, 'calendar', signal());
      expect(consents).toEqual([]);
      expect(result.fresh).toBe(false);
    });

    it('keeps an existing Gmail-only credential working for Gmail without asking Google again', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      const before = stored(ME);
      const result = await connection().ensureScope(ME, 'gmail', signal());
      expect(consents).toEqual([]);
      expect(verifiedWith).toEqual(['gmail']);
      expect([...result.granted]).toEqual(['gmail']);
      expect(stored(ME)).toBe(before);
    });

    it('verifies a Contacts-only grant with identity, without asking Gmail or Calendar', async () => {
      nextGrant = tokens('r-me', `${GOOGLE_SCOPES.contacts} openid email`);
      const result = await connection().ensureScope(ME, 'contacts', signal());
      expect([...result.granted]).toEqual(['contacts']);
      expect(verifiedWith).toEqual(['identity']);
    });

    it('refuses Contacts-only grants without verifiable identity', async () => {
      nextGrant = tokens('r-me', GOOGLE_SCOPES.contacts);
      await expect(connection().ensureScope(ME, 'contacts', signal())).rejects.toThrow('identity is unavailable');
      expect(connection().exists(ME)).toBe(false);
    });

    it('preserves a running source when adding Contacts drops its previous scope', async () => {
      store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
      const before = stored(ME);
      nextGrant = tokens('r-me-2', `${GOOGLE_SCOPES.contacts} openid email`);
      await expect(connection().ensureScope(ME, 'contacts', signal())).rejects.toBeInstanceOf(GoogleScopeLossError);
      expect(stored(ME)).toBe(before);
    });

    it('prevents a late consent from replacing that account after its Disconnect', async () => {
      let finish: ((t: GmailTokens) => void) | undefined;
      const controlled = new GoogleConnection({
        ...deps(),
        consent: () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      });
      store(WORK, tokens('r-work', BOTH));
      const first = controlled.ensureScope(ME, 'contacts', signal());
      await settle();
      expect(finish).toBeTypeOf('function');
      controlled.forget(ME);
      finish!(tokens('r-me', `${GOOGLE_SCOPES.contacts} openid email`));
      await expect(first).rejects.toBeInstanceOf(GmailAuthCancelledError);
      expect(controlled.exists(ME)).toBe(false);
      expect(controlled.exists(WORK)).toBe(true);
    });

    it('refuses before consent when that account cannot connect', async () => {
      await expect(connection().ensureScope(ME, 'gmail', signal(), () => false)).rejects.toBeInstanceOf(
        GmailAuthCancelledError,
      );
      expect(consents).toEqual([]);
    });

    it('refuses to sign in without encrypted storage', async () => {
      encryption = false;
      await expect(connection().ensureScope(ME, 'gmail', signal())).rejects.toBeInstanceOf(
        GoogleEncryptionUnavailableError,
      );
      await expect(connection().addAccount(signal())).rejects.toBeInstanceOf(GoogleEncryptionUnavailableError);
      expect(consents).toEqual([]);
    });
  });

  it('forgets one account only', () => {
    store(ME, tokens('r-me', BOTH));
    store(WORK, tokens('r-work', BOTH));
    connection().forget(WORK);
    expect(connection().exists(WORK)).toBe(false);
    expect(connection().load(ME)?.refreshToken).toBe('r-me');
  });

  describe('refresh fence', () => {
    it("stores a refresh only for the current operation of that account's stored credential", () => {
      const original = tokens('r-me', BOTH);
      store(ME, original);
      const refreshed = { ...original, accessToken: 'fresh', expiresAtMs: 1 };
      expect(
        connection().acceptRefresh({ key: ME, current: false, basis: credentialBasis(original), tokens: refreshed }),
      ).toBe(false);
      expect(
        connection().acceptRefresh({ key: ME, current: true, basis: credentialBasis(original), tokens: refreshed }),
      ).toBe(true);
      expect(connection().load(ME)?.accessToken).toBe('fresh');
    });
    it('two accounts refresh independently, and a refresh never lands in another account', () => {
      const me = tokens('r-me', BOTH),
        work = tokens('r-work', BOTH);
      store(ME, me);
      store(WORK, work);
      const workBefore = stored(WORK);
      expect(
        connection().acceptRefresh({
          key: WORK,
          current: true,
          basis: credentialBasis(me),
          tokens: { ...me, accessToken: 'wrong' },
        }),
      ).toBe(false);
      expect(stored(WORK)).toBe(workBefore);
      expect(
        connection().acceptRefresh({
          key: ME,
          current: true,
          basis: credentialBasis(me),
          tokens: { ...me, accessToken: 'me-2' },
        }),
      ).toBe(true);
      expect(
        connection().acceptRefresh({
          key: WORK,
          current: true,
          basis: credentialBasis(work),
          tokens: { ...work, accessToken: 'work-2' },
        }),
      ).toBe(true);
      expect([connection().load(ME)?.accessToken, connection().load(WORK)?.accessToken]).toEqual(['me-2', 'work-2']);
    });
    it('two concurrent runs of one account that both report tokens-updated leave it connected with the later accepted pair', () => {
      const original = tokens('r-me', BOTH);
      store(ME, original);
      const basis = credentialBasis(original);
      // Gmail and Calendar both began from the same stored pair and both refreshed it.
      const fromGmail = { ...original, accessToken: 'from-gmail', expiresAtMs: 10 };
      const fromCalendar = { ...original, accessToken: 'from-calendar', expiresAtMs: 20 };
      expect(connection().acceptRefresh({ key: ME, current: true, basis, tokens: fromGmail })).toBe(true);
      expect(connection().acceptRefresh({ key: ME, current: true, basis, tokens: fromCalendar })).toBe(true);
      expect(connection().load(ME)).toMatchObject({ accessToken: 'from-calendar', refreshToken: 'r-me' });
    });
    it("never recreates a credential removed by that account's Disconnect", () => {
      const original = tokens('r-work', BOTH);
      store(WORK, original);
      connection().forget(WORK);
      expect(
        connection().acceptRefresh({ key: WORK, current: true, basis: credentialBasis(original), tokens: original }),
      ).toBe(false);
      expect(connection().exists(WORK)).toBe(false);
    });
    it('never overwrites a credential replaced by adding a scope', () => {
      const old = tokens('r-me', GOOGLE_SCOPES.gmail);
      store(ME, tokens('r-me-2', BOTH));
      const before = stored(ME);
      expect(
        connection().acceptRefresh({
          key: ME,
          current: true,
          basis: credentialBasis(old),
          tokens: { ...old, accessToken: 'late' },
        }),
      ).toBe(false);
      expect(stored(ME)).toBe(before);
    });
  });

  describe('the credential older builds stored', () => {
    it('adopts it as the named account at boot, without asking Google', () => {
      writeLegacy(tokens('r-me', BOTH));
      expect(connection().adoptLegacyAs(ME)).toBe(true);
      expect(existsSync(tokenPath(dir))).toBe(false);
      expect(connection().load(ME)?.refreshToken).toBe('r-me');
      expect(verifiedWith).toEqual([]);
    });

    it("finishes idempotently after a crash between copy and delete, never replacing the account's own file", () => {
      store(ME, tokens('r-me-2', BOTH));
      writeLegacy(tokens('r-me', BOTH));
      expect(connection().adoptLegacyAs(ME)).toBe(true);
      expect(connection().load(ME)?.refreshToken).toBe('r-me-2');
      expect(existsSync(tokenPath(dir))).toBe(false);
      expect(connection().adoptLegacyAs(ME)).toBe(false);
    });

    it('verifies an unassigned credential at the next sign-in and files it before asking for consent', async () => {
      writeLegacy(tokens('r-me', BOTH));
      const result = await connection().ensureScope(ME, 'gmail', signal());
      expect(consents).toEqual([]);
      expect(result).toMatchObject({ account: ME, fresh: false });
      expect(existsSync(tokenPath(dir))).toBe(false);
    });

    it('deletes an unassigned credential Google reports revoked', async () => {
      writeLegacy(tokens('r-me', BOTH));
      revokedTokens.add('r-me');
      nextGrant = tokens('r-work', BOTH);
      const result = await connection().addAccount(signal());
      expect(result.account).toBe(WORK);
      expect(existsSync(tokenPath(dir))).toBe(false);
      expect(connection().exists(ME)).toBe(false);
    });

    it('discards an unassigned credential locally, without revoking, when its account already has one', async () => {
      store(ME, tokens('r-me-2', BOTH));
      writeLegacy(tokens('r-me', BOTH));
      nextGrant = tokens('r-work', BOTH);
      await connection().addAccount(signal());
      expect(existsSync(tokenPath(dir))).toBe(false);
      expect(connection().load(ME)?.refreshToken).toBe('r-me-2');
      await settle();
      expect(revoked).toEqual([]);
    });
  });

  it('never writes a token, its hash or an address to a log line', async () => {
    store(ME, tokens('r-me', GOOGLE_SCOPES.gmail));
    nextGrant = tokens('r-me-2', BOTH);
    await connection().ensureScope(ME, 'calendar', signal());
    nextGrant = tokens('r-other', BOTH);
    await connection()
      .ensureScope(ME, 'contacts', signal())
      .catch(() => undefined);
    nextGrant = tokens('r-work', BOTH);
    await connection().addAccount(signal());
    const text = logs.join('\n');
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of ['r-me', 'r-me-2', 'r-other', 'at-r-me', credentialBasis({ refreshToken: 'r-me' }), ME, WORK])
      expect(text).not.toContain(secret);
  });
});
