import { describe, expect, it } from 'vitest';
import { verifyGoogleIdentity } from './googleIdentity';
import type { GmailTokens } from '../../connectors/gmail/auth';

const credentials = { clientId: 'cid', clientSecret: 'secret' };
const tokens: GmailTokens = {
  accessToken: 'private',
  refreshToken: 'refresh',
  expiresAtMs: Date.now() + 3_600_000,
  refreshTokenExpiresAtMs: null,
  scope: 'openid email https://www.googleapis.com/auth/contacts.readonly',
};

describe('Google identity', () => {
  it('uses only fixed UserInfo GET with an in-memory bearer and a verified email', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return Response.json({ sub: 'immutable-id', email: 'Me@Example.com', email_verified: true });
    }) as typeof fetch;
    const result = await verifyGoogleIdentity(tokens, credentials, new AbortController().signal, fetchImpl);
    expect(result).toEqual({ address: 'Me@Example.com', tokens });
    expect(calls).toEqual([
      {
        url: 'https://openidconnect.googleapis.com/v1/userinfo',
        init: expect.objectContaining({
          method: 'GET',
          redirect: 'error',
          headers: { authorization: 'Bearer private' },
        }),
      },
    ]);
  });

  it('rejects an absent, unverified or malformed email without logging response data', async () => {
    for (const body of [
      { sub: 's', email: 'e@example.com', email_verified: false },
      { sub: 's' },
      { email: 'e@example.com', email_verified: true },
    ]) {
      const fetchImpl = (async () => Response.json(body)) as typeof fetch;
      await expect(verifyGoogleIdentity(tokens, credentials, new AbortController().signal, fetchImpl)).rejects.toThrow(
        'verified account email',
      );
    }
  });
});
