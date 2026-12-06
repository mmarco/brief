import { expectPrivateFile } from '../../../tests/fixtures/private-file';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  GmailAuthCancelledError,
  GmailAuthRevokedError,
  GmailAuthTimeoutError,
  GmailConsentDeclinedError,
  GmailTokenExchangeError,
  GOOGLE_SCOPES,
  GOOGLE_SIGN_IN_SCOPES,
  googleConsentScopes,
  grantedScopes,
  hasGoogleIdentityScopes,
  hasGoogleScope,
  authorize,
  buildAuthUrl,
  deleteTokens,
  identityCipher,
  loadTokens,
  makePkce,
  refreshIfNeeded,
  revokeToken,
  saveAccountTokens,
  loadAccountTokens,
  accountTokenPath,
  accountTokensExist,
  accountConsentRevision,
  deleteAccountTokens,
  tokenPath,
  tokensFromResponse,
  type GmailTokens,
  type TokenCipher,
} from './auth.js';

const CREDS = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'GOCSPX-test' };
const NOW = 1_800_000_000_000;

function tokens(over: Partial<GmailTokens> = {}): GmailTokens {
  return {
    accessToken: 'at-1',
    refreshToken: 'rt-1',
    expiresAtMs: NOW + 3_600_000,
    refreshTokenExpiresAtMs: NOW + 7 * 86_400_000,
    scope: 'https://www.googleapis.com/auth/gmail.readonly',
    ...over,
  };
}

/** Fake token endpoint: records form bodies, returns scripted responses in order. */
function fakeTokenEndpoint(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<Record<string, string>> = [];
  const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(Object.fromEntries(new URLSearchParams(String(init?.body ?? ''))));
    const r = responses.shift() ?? { status: 500, body: { error: 'exhausted' } };
    return new Response(JSON.stringify(r.body), { status: r.status });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

/** The single file older builds wrote; this build only reads it (for adoption). */
function writeLegacy(dir: string, cipher: TokenCipher, t: GmailTokens): void {
  writeFileSync(tokenPath(dir), cipher.encrypt(JSON.stringify({ version: 1, ...t })));
}
const xor: TokenCipher = {
  encrypt: (p) => Buffer.from(Buffer.from(p, 'utf8').map((b) => b ^ 0x5a)),
  decrypt: (b) => Buffer.from(b.map((x) => x ^ 0x5a)).toString('utf8'),
};

describe('legacy token file', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-gmail-auth-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads through the cipher', () => {
    writeLegacy(dir, xor, tokens());
    expect(readFileSync(tokenPath(dir), 'utf8')).not.toContain('rt-1');
    expect(loadTokens(dir, xor)).toEqual(tokens());
  });

  it('missing file → null; delete is idempotent', () => {
    expect(loadTokens(dir, identityCipher)).toBeNull();
    writeLegacy(dir, identityCipher, tokens());
    deleteTokens(dir);
    expect(existsSync(tokenPath(dir))).toBe(false);
    deleteTokens(dir);
  });

  it('corrupt or wrong-shape file → null (not a throw)', () => {
    writeFileSync(tokenPath(dir), 'garbage');
    expect(loadTokens(dir, identityCipher)).toBeNull();
    writeFileSync(tokenPath(dir), JSON.stringify({ version: 1, accessToken: 'x' }));
    expect(loadTokens(dir, identityCipher)).toBeNull();
    const failing: TokenCipher = {
      encrypt: identityCipher.encrypt,
      decrypt: () => {
        throw new Error('keychain locked');
      },
    };
    writeLegacy(dir, identityCipher, tokens());
    expect(loadTokens(dir, failing)).toBeNull();
  });

  // Value: protects=an unreadable token file is logged as class only, never its contents, the cipher's text or its path (log-failure-origins D6); fails_when=the warn reverts to err.message; why_new=the corrupt-file test checks only the null result; seam=none
  it('logs an unreadable token file as its error class, never the file text, the cipher message or the path', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      writeFileSync(tokenPath(dir), 'garbage-refresh-token-text');
      expect(loadTokens(dir, identityCipher)).toBeNull();
      const failing: TokenCipher = {
        encrypt: identityCipher.encrypt,
        decrypt: () => {
          throw new Error(`keychain locked for ${dir}`);
        },
      };
      writeLegacy(dir, identityCipher, tokens());
      expect(loadTokens(dir, failing)).toBeNull();
      expect(warn.mock.calls.map((c) => c[1])).toEqual(['SyntaxError', 'Error']);
      const logged = JSON.stringify(warn.mock.calls);
      expect(logged).not.toContain('garbage');
      expect(logged).not.toContain('keychain');
      expect(logged).not.toContain(dir);
    } finally {
      warn.mockRestore();
    }
  });

  it('tolerates a legacy file without refreshTokenExpiresAtMs', () => {
    const { refreshTokenExpiresAtMs: _drop, ...rest } = tokens();
    writeFileSync(tokenPath(dir), JSON.stringify({ version: 1, ...rest }));
    expect(loadTokens(dir, identityCipher)?.refreshTokenExpiresAtMs).toBeNull();
  });
});

describe('per-account token store', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'brief-gmail-accounts-'));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('keeps consent metadata separate from tokens and preserves it on refresh saves', () => {
    const key = 'me@gmail.com';
    saveAccountTokens(dir, identityCipher, key, tokens());
    expect(accountConsentRevision(dir, identityCipher, key)).toBe(0);
    saveAccountTokens(dir, identityCipher, key, tokens(), 1);
    expect(accountConsentRevision(dir, identityCipher, key)).toBe(1);
    expect(loadAccountTokens(dir, identityCipher, key)).toEqual(tokens());
    saveAccountTokens(dir, identityCipher, key, tokens({ accessToken: 'refreshed' }));
    expect(accountConsentRevision(dir, identityCipher, key)).toBe(1);
    expect(accountConsentRevision(dir, identityCipher, 'other@gmail.com')).toBe(0);
  });

  it('round-trips each account through the cipher, in its own private file', () => {
    saveAccountTokens(dir, xor, 'me@gmail.com', tokens());
    saveAccountTokens(dir, xor, 'me@work.com', tokens({ refreshToken: 'rt-work' }));
    expect(loadAccountTokens(dir, xor, 'me@gmail.com')).toEqual(tokens());
    expect(loadAccountTokens(dir, xor, 'me@work.com')?.refreshToken).toBe('rt-work');
    const path = accountTokenPath(dir, 'me@gmail.com');
    expect(path).not.toContain('me@gmail.com');
    expect(path.startsWith(join(dir, 'google-accounts'))).toBe(true);
    expect(readFileSync(path, 'utf8')).not.toContain('rt-1');
    expectPrivateFile(path);
    expect(accountTokenPath(dir, 'me@work.com')).not.toBe(path);
  });

  it('checks existence without decrypting, and deletes one account only', () => {
    const refusing: TokenCipher = {
      encrypt: identityCipher.encrypt,
      decrypt: () => {
        throw new Error('must not decrypt');
      },
    };
    expect(accountTokensExist(dir, 'me@gmail.com')).toBe(false);
    saveAccountTokens(dir, refusing, 'me@gmail.com', tokens());
    saveAccountTokens(dir, refusing, 'me@work.com', tokens());
    expect(accountTokensExist(dir, 'me@gmail.com')).toBe(true);
    deleteAccountTokens(dir, 'me@gmail.com');
    deleteAccountTokens(dir, 'me@gmail.com');
    expect(accountTokensExist(dir, 'me@gmail.com')).toBe(false);
    expect(accountTokensExist(dir, 'me@work.com')).toBe(true);
  });

  it('refuses a file filed under another account, a corrupt file and a legacy-shaped file', () => {
    saveAccountTokens(dir, identityCipher, 'me@gmail.com', tokens());
    mkdirSync(join(dir, 'google-accounts'), { recursive: true });
    copyFileSync(accountTokenPath(dir, 'me@gmail.com'), accountTokenPath(dir, 'me@work.com'));
    expect(loadAccountTokens(dir, identityCipher, 'me@work.com')).toBeNull();
    writeFileSync(accountTokenPath(dir, 'me@work.com'), 'garbage');
    expect(loadAccountTokens(dir, identityCipher, 'me@work.com')).toBeNull();
    writeFileSync(accountTokenPath(dir, 'me@work.com'), JSON.stringify({ version: 1, ...tokens() }));
    expect(loadAccountTokens(dir, identityCipher, 'me@work.com')).toBeNull();
    expect(loadAccountTokens(dir, identityCipher, 'missing@example.com')).toBeNull();
  });
});

describe('buildAuthUrl / makePkce', () => {
  it('encodes every required OAuth parameter', () => {
    const { verifier, challenge } = makePkce();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const u = new URL(
      buildAuthUrl({ clientId: 'c', redirectUri: 'http://127.0.0.1:1/callback', state: 's', codeChallenge: challenge }),
    );
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('scope')?.split(' ')).toEqual(GOOGLE_SIGN_IN_SCOPES);
    expect(u.searchParams.get('include_granted_scopes')).toBeNull();
    expect(u.searchParams.get('login_hint')).toBeNull();
    expect(u.searchParams.get('code_challenge')).toBe(challenge);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('state')).toBe('s');
  });

  it('Add Google account shows the account chooser, with no hint and no incremental grant', () => {
    const u = new URL(
      buildAuthUrl({
        clientId: 'c',
        redirectUri: 'http://127.0.0.1:1/callback',
        state: 's',
        codeChallenge: 'x',
        prompt: 'select_account consent',
      }),
    );
    expect(u.searchParams.get('prompt')).toBe('select_account consent');
    expect(u.searchParams.get('login_hint')).toBeNull();
    expect(u.searchParams.get('include_granted_scopes')).toBeNull();
    expect(u.searchParams.get('scope')?.split(' ')).toEqual(GOOGLE_SIGN_IN_SCOPES);
  });

  it('asks for read-only scopes plus Gmail compose and preselects the account when adding a scope', () => {
    const u = new URL(
      buildAuthUrl({
        clientId: 'c',
        redirectUri: 'http://127.0.0.1:1/callback',
        state: 's',
        codeChallenge: 'x',
        loginHint: 'me@example.com',
      }),
    );
    expect(u.searchParams.get('login_hint')).toBe('me@example.com');
    // Every source scope is read-only; compose and star sync are the two write grants, each asked for on its own.
    const { gmailCompose, gmailModify, ...readScopes } = GOOGLE_SCOPES;
    expect(gmailCompose).toBe('https://www.googleapis.com/auth/gmail.compose');
    expect(gmailModify).toBe('https://www.googleapis.com/auth/gmail.modify');
    for (const scope of Object.values(readScopes)) expect(scope).toMatch(/\.readonly$/);
    expect(u.searchParams.get('scope')?.split(' ')).toEqual([
      GOOGLE_SCOPES.gmail,
      GOOGLE_SCOPES.calendar,
      GOOGLE_SCOPES.contacts,
      GOOGLE_SCOPES.drive,
      'https://www.googleapis.com/auth/gmail.compose',
      GOOGLE_SCOPES.gmailModify,
      'openid',
      'email',
    ]);
    expect(GOOGLE_SIGN_IN_SCOPES).toContain('https://www.googleapis.com/auth/gmail.compose');
    const narrow = new URL(
      buildAuthUrl({ clientId: 'c', redirectUri: 'r', state: 's', codeChallenge: 'x', scopes: [GOOGLE_SCOPES.gmail] }),
    );
    expect(narrow.searchParams.get('scope')).toBe(GOOGLE_SCOPES.gmail);
    expect(narrow.searchParams.get('include_granted_scopes')).toBeNull();
  });
});

describe('grantedScopes', () => {
  it('reads partial grants in both directions and ignores unknown scopes', () => {
    expect([...grantedScopes({ scope: `${GOOGLE_SCOPES.gmail} ${GOOGLE_SCOPES.calendar}` })].sort()).toEqual([
      'calendar',
      'gmail',
    ]);
    expect([...grantedScopes({ scope: GOOGLE_SCOPES.gmail })]).toEqual(['gmail']);
    expect([...grantedScopes({ scope: `openid   ${GOOGLE_SCOPES.calendar}` })]).toEqual(['calendar']);
    expect(grantedScopes({ scope: '' }).size).toBe(0);
    expect(
      [
        ...grantedScopes({
          scope: 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose',
        }),
      ].sort(),
    ).toEqual(['gmail', 'gmailCompose']);
    expect(hasGoogleScope({ scope: GOOGLE_SCOPES.gmail }, 'calendar')).toBe(false);
    expect([...grantedScopes({ scope: `${GOOGLE_SCOPES.contacts} openid email` })]).toEqual(['contacts']);
    expect(hasGoogleIdentityScopes({ scope: `${GOOGLE_SCOPES.contacts} openid email` })).toBe(true);
    expect(hasGoogleIdentityScopes({ scope: 'openid https://www.googleapis.com/auth/userinfo.email' })).toBe(true);
    expect(hasGoogleIdentityScopes({ scope: 'openid' })).toBe(false);
  });
  it('grantedScopes recognises gmail.modify as gmailModify', () => {
    expect(GOOGLE_SCOPES.gmailModify).toBe('https://www.googleapis.com/auth/gmail.modify');
    expect(
      [
        ...grantedScopes({
          scope: `${GOOGLE_SCOPES.gmail} https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/gmail.modify`,
        }),
      ].sort(),
    ).toEqual(['gmail', 'gmailCompose', 'gmailModify']);
    expect(hasGoogleScope({ scope: GOOGLE_SCOPES.gmail }, 'gmailModify')).toBe(false);
  });
  it('includes star sync in every ordinary Google consent without duplicate scopes', () => {
    expect(GOOGLE_SIGN_IN_SCOPES).toContain(GOOGLE_SCOPES.gmailModify);
    expect(googleConsentScopes()).toEqual(GOOGLE_SIGN_IN_SCOPES);
    expect(new Set(GOOGLE_SIGN_IN_SCOPES).size).toBe(GOOGLE_SIGN_IN_SCOPES.length);
  });
  it('keeps the granted scopes when a refresh response omits them', () => {
    const prev = {
      accessToken: 'a',
      refreshToken: 'r',
      expiresAtMs: 0,
      refreshTokenExpiresAtMs: null,
      scope: `${GOOGLE_SCOPES.gmail} ${GOOGLE_SCOPES.calendar}`,
    };
    expect(hasGoogleScope(tokensFromResponse({ access_token: 'b', expires_in: 10 }, 0, prev), 'calendar')).toBe(true);
  });
});

describe('tokensFromResponse', () => {
  it('maps the probe-observed exchange body (expires_in + refresh_token_expires_in)', () => {
    const t = tokensFromResponse(
      {
        access_token: 'a',
        refresh_token: 'r',
        expires_in: 3599,
        refresh_token_expires_in: 604799,
        scope: 's',
        token_type: 'Bearer',
      },
      NOW,
    );
    expect(t).toEqual({
      accessToken: 'a',
      refreshToken: 'r',
      expiresAtMs: NOW + 3_599_000,
      refreshTokenExpiresAtMs: NOW + 604_799_000,
      scope: 's',
    });
  });
  it('keeps the previous refresh token when a refresh response omits it', () => {
    const t = tokensFromResponse({ access_token: 'a2', expires_in: 100 }, NOW, tokens());
    expect(t.refreshToken).toBe('rt-1');
    expect(t.scope).toBe(tokens().scope);
  });
  it('does not mistake a missing initial scope report for all scopes granted', () => {
    expect(grantedScopes(tokensFromResponse({ access_token: 'a', refresh_token: 'r' }, NOW))).toEqual(new Set());
  });
  it('throws when the access token is missing', () => {
    expect(() => tokensFromResponse({}, NOW)).toThrow(GmailTokenExchangeError);
  });
});

describe('refreshIfNeeded', () => {
  it('returns the same tokens while the access token is fresh (no network)', async () => {
    const ep = fakeTokenEndpoint([]);
    const t = tokens();
    expect(await refreshIfNeeded(t, CREDS, ep.fetchImpl, NOW)).toBe(t);
    expect(ep.calls).toHaveLength(0);
  });

  it('refreshes an expired access token with the refresh grant', async () => {
    const ep = fakeTokenEndpoint([
      { status: 200, body: { access_token: 'at-2', expires_in: 3599, refresh_token_expires_in: 604797, scope: 's' } },
    ]);
    const t = await refreshIfNeeded(tokens({ expiresAtMs: NOW - 1 }), CREDS, ep.fetchImpl, NOW);
    expect(t.accessToken).toBe('at-2');
    expect(t.refreshToken).toBe('rt-1');
    expect(ep.calls[0]).toMatchObject({
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
      client_id: CREDS.clientId,
      client_secret: CREDS.clientSecret,
    });
  });

  it('treats the 60s skew window as expired', async () => {
    const ep = fakeTokenEndpoint([{ status: 200, body: { access_token: 'at-2', expires_in: 3599 } }]);
    await refreshIfNeeded(tokens({ expiresAtMs: NOW + 30_000 }), CREDS, ep.fetchImpl, NOW);
    expect(ep.calls).toHaveLength(1);
  });

  it('400 invalid_grant (probe-observed body) → GmailAuthRevokedError, terminal', async () => {
    const ep = fakeTokenEndpoint([{ status: 400, body: { error: 'invalid_grant', error_description: 'Bad Request' } }]);
    await expect(refreshIfNeeded(tokens({ expiresAtMs: 0 }), CREDS, ep.fetchImpl, NOW)).rejects.toBeInstanceOf(
      GmailAuthRevokedError,
    );
  });

  it('a refresh token past its own expiry is reported without any network call', async () => {
    const ep = fakeTokenEndpoint([]);
    await expect(
      refreshIfNeeded(tokens({ expiresAtMs: 0, refreshTokenExpiresAtMs: NOW - 1 }), CREDS, ep.fetchImpl, NOW),
    ).rejects.toBeInstanceOf(GmailAuthRevokedError);
    expect(ep.calls).toHaveLength(0);
  });

  it('5xx → GmailTokenExchangeError (transient, not revoked)', async () => {
    const ep = fakeTokenEndpoint([{ status: 503, body: { error: 'unavailable' } }]);
    const err = await refreshIfNeeded(tokens({ expiresAtMs: 0 }), CREDS, ep.fetchImpl, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailTokenExchangeError);
    expect((err as GmailTokenExchangeError).status).toBe(503);
  });
});

describe('authorize (real loopback server, fake browser + token endpoint)', () => {
  /** "Browser" that GETs the callback the way Google would. */
  function browserThat(query: (redirectUri: string, state: string) => string) {
    return async (url: string) => {
      const u = new URL(url);
      const redirect = u.searchParams.get('redirect_uri')!;
      const state = u.searchParams.get('state')!;
      await fetch(`${redirect}?${query(redirect, state)}`);
    };
  }

  it('happy path: callback → token exchange with PKCE verifier → tokens', async () => {
    const ep = fakeTokenEndpoint([
      {
        status: 200,
        body: { access_token: 'a', refresh_token: 'r', expires_in: 3599, refresh_token_expires_in: 604799, scope: 's' },
      },
    ]);
    let seenRedirect = '';
    const t = await authorize({
      credentials: CREDS,
      fetchImpl: ep.fetchImpl,
      nowMs: () => NOW,
      onListening: (r) => {
        seenRedirect = r;
      },
      openUrl: browserThat((_r, state) => `code=the-code&state=${state}`),
    });
    expect(seenRedirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(t.accessToken).toBe('a');
    expect(t.refreshTokenExpiresAtMs).toBe(NOW + 604_799_000);
    expect(ep.calls[0]).toMatchObject({
      grant_type: 'authorization_code',
      code: 'the-code',
      redirect_uri: seenRedirect,
      client_secret: CREDS.clientSecret,
    });
    expect(ep.calls[0]?.code_verifier).toMatch(/^[A-Za-z0-9_-]{43,}$/);
  });

  it('passes the account-chooser prompt through to the consent URL', async () => {
    const ep = fakeTokenEndpoint([
      { status: 200, body: { access_token: 'a', refresh_token: 'r', expires_in: 1, scope: 's' } },
    ]);
    let prompt: string | null = null;
    const browser = browserThat((_r, state) => `code=c&state=${state}`);
    await authorize({
      credentials: CREDS,
      fetchImpl: ep.fetchImpl,
      prompt: 'select_account consent',
      openUrl: async (url) => {
        prompt = new URL(url).searchParams.get('prompt');
        await browser(url);
      },
    });
    expect(prompt).toBe('select_account consent');
  });

  it('wrong state is refused with 400 and the flow keeps waiting for the real callback', async () => {
    const ep = fakeTokenEndpoint([{ status: 200, body: { access_token: 'a', refresh_token: 'r', expires_in: 1 } }]);
    const statuses: number[] = [];
    const t = await authorize({
      credentials: CREDS,
      fetchImpl: ep.fetchImpl,
      openUrl: async (url) => {
        const u = new URL(url);
        const redirect = u.searchParams.get('redirect_uri')!;
        statuses.push((await fetch(`${redirect}?code=x&state=forged`)).status);
        statuses.push((await fetch(`${redirect}?code=real&state=${u.searchParams.get('state')}`)).status);
      },
    });
    expect(statuses).toEqual([400, 200]);
    expect(t.accessToken).toBe('a');
    expect(ep.calls[0]?.code).toBe('real');
  });

  it('error=access_denied (with valid state) → GmailConsentDeclinedError and no token call', async () => {
    const ep = fakeTokenEndpoint([]);
    const err = await authorize({
      credentials: CREDS,
      fetchImpl: ep.fetchImpl,
      openUrl: browserThat((_r, s) => `error=access_denied&state=${s}`),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailConsentDeclinedError);
    expect((err as Error).message).toContain('access_denied');
    expect(ep.calls).toHaveLength(0);
  });

  it('an error callback WITHOUT the right state is ignored (cannot abort the sign-in), and the error code is sanitized', async () => {
    const ep = fakeTokenEndpoint([{ status: 200, body: { access_token: 'a', refresh_token: 'r', expires_in: 1 } }]);
    const statuses: number[] = [];
    const t = await authorize({
      credentials: CREDS,
      fetchImpl: ep.fetchImpl,
      openUrl: async (url) => {
        const u = new URL(url);
        const redirect = u.searchParams.get('redirect_uri')!;
        statuses.push((await fetch(`${redirect}?error=access_denied`)).status); // no state → refused
        statuses.push((await fetch(`${redirect}?error=access_denied&state=forged`)).status);
        statuses.push((await fetch(`${redirect}?code=real&state=${u.searchParams.get('state')}`)).status);
      },
    });
    expect(statuses).toEqual([400, 400, 200]);
    expect(t.accessToken).toBe('a');
    const err = await authorize({
      credentials: CREDS,
      fetchImpl: fakeTokenEndpoint([]).fetchImpl,
      openUrl: browserThat((_r, s) => `error=${encodeURIComponent('<script>x</script> weird')}&state=${s}`),
    }).catch((e: unknown) => e);
    expect((err as Error).message).toContain('(scriptxscriptweird)');
  });

  it('timeout → GmailAuthTimeoutError and the port is released', async () => {
    let redirect = '';
    await expect(
      authorize({
        credentials: CREDS,
        timeoutMs: 50,
        onListening: (r) => {
          redirect = r;
        },
        openUrl: () => undefined,
      }),
    ).rejects.toBeInstanceOf(GmailAuthTimeoutError);
    await expect(fetch(redirect)).rejects.toThrow();
  });

  it('abort signal → GmailAuthCancelledError; pre-aborted signal short-circuits before listening', async () => {
    const ac = new AbortController();
    const p = authorize({
      credentials: CREDS,
      signal: ac.signal,
      openUrl: () => {
        ac.abort();
      },
    });
    await expect(p).rejects.toBeInstanceOf(GmailAuthCancelledError);
    const pre = new AbortController();
    pre.abort();
    await expect(
      authorize({ credentials: CREDS, signal: pre.signal, openUrl: () => undefined }),
    ).rejects.toBeInstanceOf(GmailAuthCancelledError);
  });

  it("non-200 token exchange → GmailTokenExchangeError carrying Google's error", async () => {
    const ep = fakeTokenEndpoint([
      { status: 401, body: { error: 'invalid_client', error_description: 'Unauthorized' } },
    ]);
    const err = await authorize({
      credentials: CREDS,
      fetchImpl: ep.fetchImpl,
      openUrl: browserThat((_r, s) => `code=c&state=${s}`),
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailTokenExchangeError);
    expect((err as Error).message).toContain('invalid_client: Unauthorized');
  });
});

describe('revokeToken', () => {
  it('returns true on 200, false on error, never throws offline, and reports every failure', async () => {
    const ok = (async () => new Response('', { status: 200 })) as typeof fetch;
    const bad = (async () => new Response('', { status: 400 })) as typeof fetch;
    const offline = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await revokeToken(tokens(), ok)).toBe(true);
      expect(warn).not.toHaveBeenCalled();
      expect(await revokeToken(tokens(), bad)).toBe(false);
      expect(await revokeToken(tokens(), offline)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(2);
      // The report never carries the token.
      expect(JSON.stringify(warn.mock.calls)).not.toContain(tokens().refreshToken);
    } finally {
      warn.mockRestore();
    }
  });

  // Value: protects=an offline revoke logs class plus system code from err.cause, never the fetch message (log-failure-origins D6); fails_when=the cause code is lost or the message returns; why_new=the revoke test only counts warnings; seam=none
  it('logs an offline revoke as its class and the system code, never the provider message', async () => {
    const offline = (async () => {
      throw Object.assign(new TypeError('fetch failed: oauth2.googleapis.com said no'), {
        cause: { code: 'ENOTFOUND' },
      });
    }) as typeof fetch;
    const weird = (async () => {
      throw Object.assign(new Error('x'), { name: 'not an identifier!', code: 'lower-case' });
    }) as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(await revokeToken(tokens(), offline)).toBe(false);
      expect(await revokeToken(tokens(), weird)).toBe(false);
      expect(warn.mock.calls.map((c) => c[1])).toEqual(['TypeError ENOTFOUND', 'Error']);
      expect(JSON.stringify(warn.mock.calls)).not.toContain('googleapis');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('authorization exchange cancellation after the real loopback callback', () => {
  const browser = async (url: string) => {
    const consent = new URL(url),
      redirect = new URL(consent.searchParams.get('redirect_uri')!);
    redirect.searchParams.set('code', 'owned-code');
    redirect.searchParams.set('state', consent.searchParams.get('state')!);
    await (await fetch(redirect)).text();
  };
  it('forwards cancellation to the token exchange request', async () => {
    const controller = new AbortController();
    let signal: AbortSignal | null | undefined;
    await authorize({
      credentials: CREDS,
      signal: controller.signal,
      openUrl: browser,
      fetchImpl: (async (_url, init) => {
        signal = init?.signal;
        return new Response(
          JSON.stringify({
            access_token: 'owned-access',
            refresh_token: 'owned-refresh',
            expires_in: 3600,
            scope: GOOGLE_SCOPES.gmail,
          }),
          { status: 200 },
        );
      }) as typeof fetch,
    });
    expect(signal).toBe(controller.signal);
  });
  it('rejects a late successful token response after Cancel', async () => {
    const controller = new AbortController();
    await expect(
      authorize({
        credentials: CREDS,
        signal: controller.signal,
        openUrl: browser,
        fetchImpl: (async () => {
          controller.abort();
          return new Response(
            JSON.stringify({
              access_token: 'late-access',
              refresh_token: 'late-refresh',
              expires_in: 3600,
              scope: GOOGLE_SCOPES.gmail,
            }),
            { status: 200 },
          );
        }) as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(GmailAuthCancelledError);
  });
  it('reports a cancelled abort-aware exchange as the existing cancellation error', async () => {
    const controller = new AbortController();
    await expect(
      authorize({
        credentials: CREDS,
        signal: controller.signal,
        openUrl: browser,
        fetchImpl: (async () => {
          controller.abort();
          throw new DOMException('owned cancelled request', 'AbortError');
        }) as typeof fetch,
      }),
    ).rejects.toBeInstanceOf(GmailAuthCancelledError);
  });
});
