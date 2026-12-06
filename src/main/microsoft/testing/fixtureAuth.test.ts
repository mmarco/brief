import { describe, expect, it } from 'vitest';
import { FIXTURE_PERSONAL, FIXTURE_WORK } from '../../../connectors/outlook-mail/test-fixtures';
import { MicrosoftAuthError } from '../authPort';
import { consentStateOf } from '../consentState';
import { fixtureMicrosoftAuth } from './fixtureAuth';
import { mailWriteScopes, starWriteScopes } from '../scopes';

it('models mail reads granted independently from blocked write consent', async () => {
  const auth = fixtureMicrosoftAuth('default', () => NOW, { blockMailWrite: true });
  const granted = await auth.interactive(ask(MAIL, FIXTURE_WORK.address));
  await expect(auth.interactive(ask(mailWriteScopes(), FIXTURE_WORK.address))).rejects.toMatchObject({
    code: 'AADSTS90094',
  });
  const read = await auth.silent({ scopes: MAIL, cache: granted.cache, homeAccountId: granted.result.homeAccountId });
  expect(read.result.scopes).toContain('https://graph.microsoft.com/Mail.Read');
  expect(read.result.scopes).not.toContain('https://graph.microsoft.com/Mail.Send');
});

const NOW = Date.UTC(2026, 9, 13);
const SIGN_IN = ['openid', 'profile', 'offline_access', 'https://graph.microsoft.com/User.Read'];
const MAIL = [...SIGN_IN, 'https://graph.microsoft.com/Mail.Read'];
const ask = (scopes: readonly string[], loginHint?: string, signal = new AbortController().signal) => ({
  scopes,
  ...(loginHint === undefined ? {} : { loginHint }),
  prompt: 'consent' as const,
  cache: null,
  signal,
});

describe('fixtureMicrosoftAuth', () => {
  it('default grants the hinted account', async () => {
    const auth = fixtureMicrosoftAuth('default', () => NOW);
    const out = await auth.interactive(ask(MAIL, FIXTURE_WORK.address));
    expect(out.result).toMatchObject({
      username: FIXTURE_WORK.address,
      tenantId: FIXTURE_WORK.tenantId,
      accessToken: `fixture-at:${FIXTURE_WORK.address}`,
      scopes: MAIL,
    });
    expect(out.cache).toBe(`fixture-cache:${FIXTURE_WORK.address}`);
  });
  it('without a hint, the personal account first, then the work one', async () => {
    const auth = fixtureMicrosoftAuth('default', () => NOW);
    expect((await auth.interactive(ask(SIGN_IN))).result.username).toBe(FIXTURE_PERSONAL.address);
    expect((await auth.interactive(ask(SIGN_IN))).result.username).toBe(FIXTURE_WORK.address);
    expect((await auth.interactive(ask(SIGN_IN))).result.username).toBe(FIXTURE_WORK.address);
  });
  it('admin-approval grants the work sign-in but refuses its Mail.Read; personal mail is granted', async () => {
    const auth = fixtureMicrosoftAuth('admin-approval', () => NOW);
    expect((await auth.interactive(ask(SIGN_IN, FIXTURE_WORK.address))).result.username).toBe(FIXTURE_WORK.address);
    const refused = auth.interactive(ask(MAIL, FIXTURE_WORK.address));
    await expect(refused).rejects.toBeInstanceOf(MicrosoftAuthError);
    await expect(refused).rejects.toMatchObject({ code: 'AADSTS90094', error: 'access_denied' });
    expect(consentStateOf(await refused.catch((e: unknown) => e))).toBe('admin-approval-needed');
    expect((await auth.interactive(ask(MAIL, FIXTURE_PERSONAL.address))).result.username).toBe(
      FIXTURE_PERSONAL.address,
    );
    await expect(
      auth.silent({ scopes: MAIL, homeAccountId: 'h', cache: `fixture-cache:${FIXTURE_WORK.address}` }),
    ).rejects.toMatchObject({ code: 'AADSTS65001' });
  });
  // Value: protects=the admin-approval mode also refuses write grants (star sync and compose) as the tenant would, so
  // e2e can drive Allow star sync to a refusal on an account that reads; fails_when=a write grant is granted in that
  // mode or reading changes; why_new=complete-uat-ws03-chat-threads-stars 5.4; seam=none
  it('admin-approval refuses write grants, star sync included, for every account, and keeps personal reads', async () => {
    const auth = fixtureMicrosoftAuth('admin-approval', () => NOW);
    for (const scopes of [starWriteScopes(), mailWriteScopes()]) {
      const refused = auth.interactive(ask(scopes, FIXTURE_PERSONAL.address));
      await expect(refused).rejects.toMatchObject({ code: 'AADSTS90094' });
      expect(consentStateOf(await refused.catch((e: unknown) => e))).toBe('admin-approval-needed');
      await expect(
        auth.silent({ scopes, homeAccountId: 'h', cache: `fixture-cache:${FIXTURE_PERSONAL.address}` }),
      ).rejects.toMatchObject({ code: 'AADSTS65001' });
    }
    const read = await auth.silent({
      scopes: MAIL,
      homeAccountId: 'h',
      cache: `fixture-cache:${FIXTURE_PERSONAL.address}`,
    });
    expect(read.result.username).toBe(FIXTURE_PERSONAL.address);
    // The default mode grants star sync when asked.
    const granted = await fixtureMicrosoftAuth('default', () => NOW).interactive(
      ask(starWriteScopes(), FIXTURE_PERSONAL.address),
    );
    expect(granted.result.scopes).toContain('https://graph.microsoft.com/Mail.ReadWrite');
  });
  it('oauth-pending never resolves and rejects with user_cancelled on abort', async () => {
    const auth = fixtureMicrosoftAuth('oauth-pending', () => NOW);
    const abort = new AbortController();
    let settled = false;
    const run = auth.interactive(ask(SIGN_IN, undefined, abort.signal));
    void run.then(
      () => (settled = true),
      () => (settled = true),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    abort.abort();
    await expect(run).rejects.toMatchObject({ code: 'user_cancelled' });
  });
  it('silent returns the held account token for an hour', async () => {
    const auth = fixtureMicrosoftAuth('default', () => NOW);
    const out = await auth.silent({
      scopes: MAIL,
      homeAccountId: 'h',
      cache: `fixture-cache:${FIXTURE_PERSONAL.address}`,
    });
    expect(out.result).toMatchObject({
      accessToken: `fixture-at:${FIXTURE_PERSONAL.address}`,
      expiresAtMs: NOW + 3_600_000,
    });
    expect(out.cache).toBe(`fixture-cache:${FIXTURE_PERSONAL.address}`);
    await expect(
      auth.silent({ scopes: MAIL, homeAccountId: 'h', cache: 'fixture-cache:nobody@example.com' }),
    ).rejects.toMatchObject({
      code: 'no_tokens_found',
    });
  });
  it('blockSignIn refuses the sign-in itself as an admin-approval refusal', async () => {
    const auth = fixtureMicrosoftAuth('default', () => NOW, { blockSignIn: true });
    const refused = auth.interactive(ask(SIGN_IN));
    await expect(refused).rejects.toMatchObject({ code: 'AADSTS90094', error: 'access_denied' });
    expect(consentStateOf(await refused.catch((e: unknown) => e))).toBe('admin-approval-needed');
  });
});
