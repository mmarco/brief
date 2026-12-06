import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  interactive: vi.fn(),
  silent: vi.fn(),
  deserialized: [] as string[],
  configs: [] as unknown[],
  account: { homeAccountId: 'h', tenantId: 't', username: 'me@contoso.com' } as unknown,
}));

// Only the client is faked; AuthError, ServerError and InteractionRequiredAuthError are MSAL 7.0.1's own classes.
vi.mock('@azure/msal-node', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@azure/msal-node')>();
  class PublicClientApplication {
    constructor(config: unknown) {
      state.configs.push(config);
    }
    getTokenCache() {
      return {
        deserialize: (s: string) => {
          if (s === 'corrupt') throw new SyntaxError('Unexpected token');
          state.deserialized.push(s);
        },
        serialize: () => 'serialized',
        getAccountByHomeId: async () => state.account,
      };
    }
    acquireTokenInteractive = state.interactive;
    acquireTokenSilent = state.silent;
  }
  return { ...actual, PublicClientApplication };
});

import { AuthError, InteractionRequiredAuthError, ServerError } from '@azure/msal-node';
import { MicrosoftAuthError } from './authPort';
import { consentStateOf } from './consentState';
import { createMsalAuth, toMicrosoftAuthError } from './msalAuth';

const result = {
  accessToken: 'at',
  expiresOn: new Date(5000),
  tenantId: 't',
  scopes: ['Mail.Read'],
  account: { homeAccountId: 'h', tenantId: 't', username: 'me@contoso.com' },
};

beforeEach(() => {
  state.interactive.mockReset();
  state.silent.mockReset();
  state.deserialized = [];
  state.configs = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe('createMsalAuth', () => {
  it('runs interactive sign-in on the common authority with the given cache and returns the new cache', async () => {
    state.interactive.mockResolvedValue(result);
    const open = vi.fn(async () => {});
    const out = await createMsalAuth('client', open, 60_000).interactive({
      scopes: ['openid'],
      prompt: 'select_account',
      cache: 'old',
      signal: new AbortController().signal,
    });
    expect(state.configs).toEqual([
      { auth: { clientId: 'client', authority: 'https://login.microsoftonline.com/common' } },
    ]);
    expect(state.deserialized).toEqual(['old']);
    expect(state.interactive.mock.calls[0]![0]).toMatchObject({
      scopes: ['openid'],
      prompt: 'select_account',
      openBrowser: open,
    });
    expect(out).toEqual({
      result: {
        accessToken: 'at',
        expiresAtMs: 5000,
        tenantId: 't',
        username: 'me@contoso.com',
        homeAccountId: 'h',
        scopes: ['Mail.Read'],
      },
      cache: 'serialized',
    });
  });

  it('maps an AADSTS code out of the error message', async () => {
    state.interactive.mockRejectedValue(
      new AuthError('access_denied', 'corr', 'AADSTS90094: The grant requires admin permission.'),
    );
    await expect(
      createMsalAuth('c', async () => {}, 60_000).interactive({
        scopes: [],
        prompt: 'consent',
        cache: null,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ name: 'MicrosoftAuthError', code: 'AADSTS90094' });
  });

  it('gives up at the timeout and on abort without a result', async () => {
    state.interactive.mockReturnValue(new Promise(() => {}));
    const abort = new AbortController();
    const run = createMsalAuth('c', async () => {}, 60_000).interactive({
      scopes: [],
      prompt: 'consent',
      cache: null,
      signal: abort.signal,
    });
    abort.abort();
    await expect(run).rejects.toMatchObject({ code: 'user_cancelled' });

    vi.useFakeTimers();
    const timed = createMsalAuth('c', async () => {}, 60_000).interactive({
      scopes: [],
      prompt: 'consent',
      cache: null,
      signal: new AbortController().signal,
    });
    const settled = expect(timed).rejects.toMatchObject({ code: 'timed_out' });
    await vi.advanceTimersByTimeAsync(60_000);
    await settled;
  });

  it('refuses at once when the signal is already aborted', async () => {
    state.interactive.mockReturnValue(new Promise(() => {}));
    const abort = new AbortController();
    abort.abort();
    await expect(
      createMsalAuth('c', async () => {}, 60_000).interactive({
        scopes: [],
        prompt: 'consent',
        cache: null,
        signal: abort.signal,
      }),
    ).rejects.toMatchObject({ code: 'user_cancelled' });
  });

  it('leaves no unhandled rejection when MSAL fails after an abort', async () => {
    let fail: (e: unknown) => void = () => {};
    state.interactive.mockReturnValue(
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    );
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const abort = new AbortController();
      const run = createMsalAuth('c', async () => {}, 60_000).interactive({
        scopes: [],
        prompt: 'consent',
        cache: null,
        signal: abort.signal,
      });
      abort.abort();
      await expect(run).rejects.toMatchObject({ code: 'user_cancelled' });
      fail(new Error('loopback closed late'));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('acquires silently for the held account', async () => {
    state.silent.mockResolvedValue(result);
    const out = await createMsalAuth('c', async () => {}, 60_000).silent({
      scopes: ['x'],
      homeAccountId: 'h',
      cache: 'c1',
    });
    expect(state.configs).toEqual([{ auth: { clientId: 'c', authority: 'https://login.microsoftonline.com/common' } }]);
    expect(state.deserialized).toEqual(['c1']);
    expect(state.silent.mock.calls[0]![0]).toMatchObject({
      account: state.account,
      scopes: ['x'],
      forceRefresh: false,
    });
    expect(out.cache).toBe('serialized');
  });

  it('turns a corrupt cache into a MicrosoftAuthError on either path', async () => {
    const auth = createMsalAuth('c', async () => {}, 60_000);
    await expect(
      auth.interactive({ scopes: [], prompt: 'consent', cache: 'corrupt', signal: new AbortController().signal }),
    ).rejects.toBeInstanceOf(MicrosoftAuthError);
    await expect(auth.silent({ scopes: [], homeAccountId: 'h', cache: 'corrupt' })).rejects.toBeInstanceOf(
      MicrosoftAuthError,
    );
    expect(state.interactive).not.toHaveBeenCalled();
  });
});

// The shapes MSAL 7.0.1 throws: ResponseHandler builds a ServerError from the token endpoint's error, with the
// description inside "Error(s): … - Description: …" and error_codes[0] (a number at runtime) as errorNo.
const described = (no: number, description: string): string =>
  `Error(s): ${no} - Timestamp: 2026-10-14 01:00:00Z - Description: ${description} - Correlation ID: c - Trace ID: t`;
const serverError = (code: string, no: number, description: string): ServerError =>
  new ServerError(code, 'c', described(no, description), undefined, no as unknown as string, 400);

describe('toMicrosoftAuthError → consentStateOf (D135)', () => {
  it.each([
    [
      'a refresh refused for sign-in frequency',
      serverError('invalid_grant', 70043, 'AADSTS70043: The refresh token has expired or is invalid.'),
      { code: 'AADSTS70043', error: 'invalid_grant' },
      'reconnect-needed',
    ],
    [
      'a session revoked by a password change',
      serverError(
        'invalid_grant',
        50133,
        'AADSTS50133: Session is invalid due to expiration or recent password change.',
      ),
      { code: 'AADSTS50133', error: 'invalid_grant' },
      'reconnect-needed',
    ],
    [
      'a tenant that needs admin approval',
      new AuthError('access_denied', 'c', 'AADSTS90094: The grant requires admin permission.'),
      { code: 'AADSTS90094', error: 'access_denied' },
      'admin-approval-needed',
    ],
    [
      'a claims challenge with an unlisted code',
      new InteractionRequiredAuthError(
        'interaction_required',
        'c',
        described(50158, 'AADSTS50158: External security challenge not satisfied.'),
        undefined,
        't',
        't',
        '{"access_token":{"acrs":{"essential":true,"value":"c1"}}}',
      ),
      {
        code: 'AADSTS50158',
        error: 'interaction_required',
        claims: '{"access_token":{"acrs":{"essential":true,"value":"c1"}}}',
      },
      'reconnect-needed',
    ],
    [
      "MSAL's local no_tokens_found",
      new InteractionRequiredAuthError('no_tokens_found', 'c', 'No refresh token found in the cache. Please sign-in.'),
      { code: 'no_tokens_found', error: 'no_tokens_found', claims: null },
      'reconnect-needed',
    ],
    [
      'a user who declined consent',
      new AuthError('access_denied', 'c', 'AADSTS65004: User declined to consent to access the app.'),
      { code: 'AADSTS65004', error: 'access_denied' },
      'permission-missing',
    ],
  ] as const)('%s', (_name, thrown, fields, consent) => {
    const mapped = toMicrosoftAuthError(thrown);
    expect(mapped).toMatchObject({ name: 'MicrosoftAuthError', ...fields });
    expect(consentStateOf(mapped)).toBe(consent);
  });

  it('falls back to the numeric server error number when the description carries no AADSTS code', () => {
    const mapped = toMicrosoftAuthError(serverError('invalid_grant', 50132, 'N/A'));
    expect(mapped).toMatchObject({ code: 'AADSTS50132', error: 'invalid_grant', claims: null });
  });
});
