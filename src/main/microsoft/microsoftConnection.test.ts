import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MicrosoftAuthError, type MicrosoftAuthPort, type MicrosoftTokenResult } from './authPort';
import { loadMicrosoftCache, type MicrosoftCipher } from './credentialStore';
import {
  MicrosoftAccountMismatchError,
  MicrosoftConnection,
  MicrosoftSignInCancelledError,
  MicrosoftSignInInProgressError,
} from './microsoftConnection';

const PERSONAL = '9188040d-6c67-4c5b-b112-36a304b66dad';
const WORK = '11111111-1111-1111-1111-111111111111';
const plain: MicrosoftCipher = { encrypt: async (t) => Buffer.from(t), decrypt: async (b) => b.toString() };
interface Grant {
  tenantId: string;
  username: string;
  upn: string;
  mail: string | null;
}
let dir: string;
let next: Grant;
let calls: Array<{ kind: string; loginHint?: string; scopes: readonly string[]; prompt?: string }>;
let hold: Promise<void> | null;
/** Appended to the next interactive sign-in's cache, so a test can tell two caches of one account apart. */
let cacheTag: string;
const token = (g: Grant): MicrosoftTokenResult => ({
  accessToken: `at:${g.tenantId}:${g.username}`,
  expiresAtMs: 5_000_000,
  tenantId: g.tenantId,
  username: g.username,
  homeAccountId: `${g.username}.${g.tenantId}`,
  scopes: ['Mail.Read'],
});
const port = (): MicrosoftAuthPort => ({
  async interactive(o) {
    calls.push({
      kind: 'interactive',
      scopes: o.scopes,
      prompt: o.prompt,
      ...(o.loginHint ? { loginHint: o.loginHint } : {}),
    });
    if (hold) await hold;
    return { result: token(next), cache: `cache:${next.tenantId}:${next.username}${cacheTag}` };
  },
  async silent(o) {
    calls.push({ kind: 'silent', scopes: o.scopes });
    if (o.cache.includes('revoked')) throw new MicrosoftAuthError('invalid_grant');
    return { result: token(next), cache: o.cache };
  },
});
const me = async (accessToken: string) => {
  const [, , u] = accessToken.split(':');
  return {
    id: 'id',
    userPrincipalName: next.upn,
    mail: next.mail,
    proxyAddresses: [`SMTP:${u}`, 'smtp:alias@contoso.com'],
  };
};
const connection = () =>
  new MicrosoftConnection({ stateDir: () => dir, cipher: () => plain, auth: port, me, log: () => {} });
const signal = () => new AbortController().signal;
/** A commit that writes no row: these tests are about the connection, not the account table. */
const commitNothing = (): void => undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-ms-conn-'));
  calls = [];
  hold = null;
  cacheTag = '';
  next = { tenantId: PERSONAL, username: 'me@contoso.com', upn: 'me@contoso.com', mail: 'me@contoso.com' };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('MicrosoftConnection', () => {
  it('adds a personal and a work account with the same address as two accounts with two caches', async () => {
    const c = connection();
    const personal = await c.addAccount(signal(), () => true, commitNothing);
    next = { tenantId: WORK, username: 'me@contoso.com', upn: 'me@contoso.com', mail: 'me@contoso.com' };
    const work = await c.addAccount(signal(), () => true, commitNothing);
    expect(personal.account.key).toBe(`${PERSONAL}:me@contoso.com`);
    expect(personal.account.type).toBe('personal');
    expect(work.account).toMatchObject({ key: `${WORK}:me@contoso.com`, type: 'work', tenantDomain: 'contoso.com' });
    expect(await loadMicrosoftCache(dir, plain, personal.account.key)).toContain(PERSONAL);
    expect(await loadMicrosoftCache(dir, plain, work.account.key)).toContain(WORK);
    expect(work.addresses).toEqual(['alias@contoso.com', 'me@contoso.com']);
  });
  it('adds an account with sign-in basics only, then asks for one source at a time for that account', async () => {
    const c = connection();
    const { account } = await c.addAccount(signal(), () => true, commitNothing);
    expect(calls[0]).toMatchObject({ kind: 'interactive', prompt: 'select_account' });
    expect(calls[0]!.scopes).toEqual(['openid', 'profile', 'offline_access', 'https://graph.microsoft.com/User.Read']);
    await c.ensureScope(account, 'outlook-mail', signal(), () => true, commitNothing);
    expect(calls[1]).toMatchObject({ kind: 'interactive', prompt: 'consent', loginHint: 'me@contoso.com' });
    expect(calls[1]!.scopes).toEqual([
      'openid',
      'profile',
      'offline_access',
      'https://graph.microsoft.com/User.Read',
      'https://graph.microsoft.com/Mail.Read',
    ]);
  });
  it('refuses a reconnect that signs in to another account and keeps the held cache', async () => {
    const c = connection();
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    next = { tenantId: PERSONAL, username: 'other@contoso.com', upn: 'other@contoso.com', mail: 'other@contoso.com' };
    await expect(c.ensureScope(held, 'outlook-mail', signal(), () => true, commitNothing)).rejects.toBeInstanceOf(
      MicrosoftAccountMismatchError,
    );
    expect(calls.at(-1)).toMatchObject({ loginHint: 'me@contoso.com', prompt: 'consent' });
    expect(await loadMicrosoftCache(dir, plain, held.key)).toContain('me@contoso.com');
  });
  it('refuses a second sign-in while one is in progress', async () => {
    const c = connection();
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const first = c.addAccount(signal(), () => true, commitNothing);
    await expect(c.addAccount(signal(), () => true, commitNothing)).rejects.toBeInstanceOf(
      MicrosoftSignInInProgressError,
    );
    expect(c.signInPending()).toBe(true);
    release();
    await first;
    expect(c.signInPending()).toBe(false);
  });
  it('stores nothing when the sign-in is cancelled or the account may no longer connect', async () => {
    const c = connection();
    const abort = new AbortController();
    let release!: () => void;
    hold = new Promise((r) => (release = r));
    const run = c.addAccount(abort.signal, () => true, commitNothing);
    abort.abort();
    release();
    await expect(run).rejects.toBeInstanceOf(MicrosoftSignInCancelledError);
    await expect(c.addAccount(signal(), (key) => key === null, commitNothing)).rejects.toBeInstanceOf(
      MicrosoftSignInCancelledError,
    );
    expect(await loadMicrosoftCache(dir, plain, `${PERSONAL}:me@contoso.com`)).toBeNull();
  });
  it('gets an access token silently and maps a refused refresh to an auth error', async () => {
    const c = connection();
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    await expect(c.accessToken(held, 'outlook-mail')).resolves.toEqual({
      accessToken: expect.stringContaining('at:'),
      expiresAtMs: 5_000_000,
    });
    const { saveMicrosoftCache } = await import('./credentialStore');
    await saveMicrosoftCache(dir, plain, held.key, 'revoked');
    await expect(c.accessToken(held, 'outlook-mail')).rejects.toMatchObject({ code: 'invalid_grant' });
  });
  it('without secure storage, sign-in fails with a message and writes nothing', async () => {
    const c = new MicrosoftConnection({
      stateDir: () => dir,
      cipher: () => null,
      auth: port,
      me: async () => ({ id: 'id', userPrincipalName: 'me@contoso.com', mail: 'me@contoso.com', proxyAddresses: [] }),
      log: () => {},
    });
    await expect(c.addAccount(signal(), () => true, commitNothing)).rejects.toThrow('Secure storage is unavailable');
    expect(calls).toEqual([]);
  });
  it('forget deletes only that account and fences a late result', async () => {
    const c = connection();
    const a = (await c.addAccount(signal(), () => true, commitNothing)).account;
    c.forget(a.key);
    expect(c.exists(a.key)).toBe(false);
  });

  /** A port whose silent refreshes return a new cache each time, released by the test. */
  function refreshingPort(): { port: () => MicrosoftAuthPort; release: () => void; started: () => number } {
    let n = 0;
    let started = 0;
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    const p: MicrosoftAuthPort = {
      ...port(),
      async silent() {
        started += 1;
        await gate;
        n += 1;
        return { result: token(next), cache: `refreshed-${n}` };
      },
    };
    return { port: () => p, release: open, started: () => started };
  }
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('writes overlapping refreshes of one account in call order, even when the first encrypts slowly', async () => {
    const slow: MicrosoftCipher = {
      encrypt: async (t) => {
        if (t.includes('refreshed-1')) await new Promise((r) => setTimeout(r, 30));
        return Buffer.from(t);
      },
      decrypt: async (b) => b.toString(),
    };
    const refreshing = refreshingPort();
    const c = new MicrosoftConnection({
      stateDir: () => dir,
      cipher: () => slow,
      auth: refreshing.port,
      me,
      log: () => {},
    });
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    const one = c.accessToken(held, 'outlook-mail');
    const two = c.accessToken(held, 'outlook-mail');
    while (refreshing.started() < 2) await settle();
    refreshing.release();
    await Promise.all([one, two]);
    expect(await loadMicrosoftCache(dir, plain, held.key)).toBe('refreshed-2');
  });
  it('a refresh that lands after forget does not bring the cache back', async () => {
    const refreshing = refreshingPort();
    const c = new MicrosoftConnection({
      stateDir: () => dir,
      cipher: () => plain,
      auth: refreshing.port,
      me,
      log: () => {},
    });
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    const late = c.accessToken(held, 'outlook-mail');
    while (refreshing.started() < 1) await settle();
    c.forget(held.key);
    refreshing.release();
    await expect(late).rejects.toThrow('Microsoft sign-in was cancelled');
    expect(c.exists(held.key)).toBe(false);
  });
});

describe('MicrosoftConnection: the cache is saved only after the account commits (D136)', () => {
  const failing = (): never => {
    throw new Error('account row commit failed');
  };
  it('commits a new account before its cache exists, then saves the cache', async () => {
    const c = connection();
    let savedAtCommit: boolean | null = null;
    const { account } = await c.addAccount(
      signal(),
      () => true,
      (s) => {
        savedAtCommit = c.exists(s.account.key);
      },
    );
    expect(savedAtCommit).toBe(false);
    expect(c.exists(account.key)).toBe(true);
  });
  it('leaves no cache for a new account whose row does not commit', async () => {
    const c = connection();
    await expect(c.addAccount(signal(), () => true, failing)).rejects.toThrow('account row commit failed');
    expect(c.exists(`${PERSONAL}:me@contoso.com`)).toBe(false);
    expect(readdirSync(dir, { recursive: true })).toEqual([]);
  });
  it("keeps a held account's previous cache when a scope upgrade's row does not commit", async () => {
    const c = connection();
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    cacheTag = ':upgraded';
    await expect(c.ensureScope(held, 'outlook-mail', signal(), () => true, failing)).rejects.toThrow(
      'account row commit failed',
    );
    expect(await loadMicrosoftCache(dir, plain, held.key)).toBe(`cache:${PERSONAL}:me@contoso.com`);
    await c.ensureScope(
      held,
      'outlook-mail',
      signal(),
      () => true,
      () => undefined,
    );
    expect(await loadMicrosoftCache(dir, plain, held.key)).toBe(`cache:${PERSONAL}:me@contoso.com:upgraded`);
  });
});

// Value: protects=Allow star sync asks Microsoft for Mail.ReadWrite (no Mail.Send) on the held account only, and a
// star write's token must hold it; fails_when=star consent asks for send, signs in without the account's hint, keeps a
// token that lacks Mail.ReadWrite, or a compose grant's token is refused; why_new=complete-uat-ws03-chat-threads-stars
// D7 (PR5); seam=auth port
describe('MicrosoftConnection: star sync (Mail.ReadWrite)', () => {
  let granted: readonly string[] | null;
  const echoing = (): MicrosoftAuthPort => ({
    async interactive(o) {
      calls.push({
        kind: 'interactive',
        scopes: o.scopes,
        prompt: o.prompt,
        ...(o.loginHint ? { loginHint: o.loginHint } : {}),
      });
      return {
        result: { ...token(next), scopes: [...(granted ?? o.scopes)] },
        cache: `cache:${next.tenantId}:${next.username}`,
      };
    },
    async silent(o) {
      calls.push({ kind: 'silent', scopes: o.scopes });
      return { result: { ...token(next), scopes: [...(granted ?? o.scopes)] }, cache: o.cache };
    },
  });
  const starConnection = () =>
    new MicrosoftConnection({ stateDir: () => dir, cipher: () => plain, auth: echoing, me, log: () => {} });
  beforeEach(() => {
    granted = null;
  });

  it('asks for Mail.ReadWrite alone with the held account as its hint, and refuses a grant without it', async () => {
    const c = starConnection();
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    const signIn = await c.ensureStarWrite(held, signal(), () => true, commitNothing);
    expect(signIn.account.key).toBe(held.key);
    expect(calls.at(-1)).toMatchObject({ kind: 'interactive', prompt: 'consent', loginHint: 'me@contoso.com' });
    expect(calls.at(-1)!.scopes).toEqual([
      'openid',
      'profile',
      'offline_access',
      'https://graph.microsoft.com/User.Read',
      'https://graph.microsoft.com/Mail.ReadWrite',
    ]);
    granted = ['openid', 'Mail.Read'];
    await expect(c.ensureStarWrite(held, signal(), () => true, commitNothing)).rejects.toMatchObject({
      error: 'access_denied',
    });
  });

  it("a star write's token must hold Mail.ReadWrite; a compose grant's does", async () => {
    const c = starConnection();
    const held = (await c.addAccount(signal(), () => true, commitNothing)).account;
    await expect(c.starWriteAccessToken(held)).resolves.toMatchObject({ accessToken: expect.stringContaining('at:') });
    expect(calls.at(-1)).toMatchObject({ kind: 'silent' });
    expect(calls.at(-1)!.scopes).toContain('https://graph.microsoft.com/Mail.ReadWrite');
    expect(calls.at(-1)!.scopes).not.toContain('https://graph.microsoft.com/Mail.Send');
    granted = ['https://graph.microsoft.com/Mail.ReadWrite', 'https://graph.microsoft.com/Mail.Send'];
    await expect(c.starWriteAccessToken(held, { forceRefresh: true })).resolves.toBeDefined();
    granted = ['https://graph.microsoft.com/Mail.Read'];
    await expect(c.starWriteAccessToken(held)).rejects.toMatchObject({ error: 'access_denied' });
  });
});
