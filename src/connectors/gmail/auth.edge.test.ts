/**
 * Gmail OAuth edge paths not covered by auth.test.ts (ship coverage audit,
 * Inc 12): loopback callbacks with neither code nor error, non-/callback
 * paths, a non-JSON token-endpoint body, and tokensFromResponse fallbacks.
 */
import { describe, expect, it } from 'vitest';
import { GMAIL_SCOPES, GmailTokenExchangeError, authorize, tokensFromResponse, type GmailTokens } from './auth.js';

const CREDS = { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'GOCSPX-test' };
const NOW = 1_800_000_000_000;

function tokens(over: Partial<GmailTokens> = {}): GmailTokens {
  return {
    accessToken: 'at-1',
    refreshToken: 'rt-1',
    expiresAtMs: NOW + 3_600_000,
    refreshTokenExpiresAtMs: NOW + 7 * 86_400_000,
    scope: GMAIL_SCOPES.join(' '),
    ...over,
  };
}

describe('authorize loopback edge cases', () => {
  it('a valid-state callback with neither code nor error is refused (400) and the flow keeps waiting; non-/callback paths 404', async () => {
    const calls: Array<Record<string, string>> = [];
    const fetchImpl = (async (_u: string | URL | Request, init?: RequestInit) => {
      calls.push(Object.fromEntries(new URLSearchParams(String(init?.body ?? ''))));
      return new Response(JSON.stringify({ access_token: 'a', refresh_token: 'r', expires_in: 60 }), { status: 200 });
    }) as typeof fetch;
    const statuses: number[] = [];
    const t = await authorize({
      credentials: CREDS,
      fetchImpl,
      nowMs: () => NOW,
      openUrl: async (url) => {
        const u = new URL(url);
        const redirect = u.searchParams.get('redirect_uri')!;
        const state = u.searchParams.get('state')!;
        const origin = new URL(redirect).origin;
        statuses.push((await fetch(`${origin}/`)).status); // wrong path
        statuses.push((await fetch(`${origin}/favicon.ico`)).status); // wrong path
        statuses.push((await fetch(`${redirect}?state=${state}`)).status); // no code, no error
        statuses.push((await fetch(`${redirect}?code=real&state=${state}`)).status);
      },
    });
    expect(statuses).toEqual([404, 404, 400, 200]);
    expect(t.accessToken).toBe('a');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.code).toBe('real');
  });

  it('a non-JSON token-endpoint body → GmailTokenExchangeError(invalid_response) carrying the clipped text', async () => {
    const fetchImpl = (async () => new Response('<html>502 Bad Gateway</html>', { status: 502 })) as typeof fetch;
    const err = await authorize({
      credentials: CREDS,
      fetchImpl,
      openUrl: async (url) => {
        const u = new URL(url);
        await fetch(`${u.searchParams.get('redirect_uri')}?code=c&state=${u.searchParams.get('state')}`);
      },
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(GmailTokenExchangeError);
    expect((err as GmailTokenExchangeError).status).toBe(502);
    expect((err as Error).message).toContain('invalid_response');
    expect((err as Error).message).toContain('502 Bad Gateway');
  });
});

describe('tokensFromResponse fallbacks', () => {
  it('a body without refresh_token and no previous tokens throws (status 200, missing_tokens)', () => {
    const err = (() => {
      try {
        tokensFromResponse({ access_token: 'a', expires_in: 10 }, NOW);
        return null;
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(GmailTokenExchangeError);
    expect((err as GmailTokenExchangeError).status).toBe(200);
    expect((err as Error).message).toContain('missing_tokens');
  });

  it('inherits refreshTokenExpiresAtMs and scope from the previous tokens when the refresh body omits them', () => {
    const prev = tokens({ scope: 'custom-scope', refreshTokenExpiresAtMs: NOW + 1234 });
    const next = tokensFromResponse({ access_token: 'a2' }, NOW, prev);
    expect(next).toEqual({
      accessToken: 'a2',
      refreshToken: 'rt-1',
      expiresAtMs: NOW + 3600 * 1000, // default expires_in
      refreshTokenExpiresAtMs: NOW + 1234,
      scope: 'custom-scope',
    });
  });

  it('with no previous tokens or reported scope → no invented grant', () => {
    const next = tokensFromResponse({ access_token: 'a', refresh_token: 'r', expires_in: 5 }, NOW);
    expect(next.refreshTokenExpiresAtMs).toBeNull();
    expect(next.scope).toBe('');
    expect(next.expiresAtMs).toBe(NOW + 5000);
  });
});
