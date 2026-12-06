/**
 * The production MicrosoftAuthPort over @azure/msal-node (D133): the only MSAL importer
 * (`tests/microsoftImports.test.ts`). Every call runs on a fresh client whose cache comes from Brief's store (D136).
 */
import { AuthError, PublicClientApplication, type AuthenticationResult } from '@azure/msal-node';
import { MicrosoftAuthError, type MicrosoftAuthPort, type MicrosoftTokenResult } from './authPort.js';

const AUTHORITY = 'https://login.microsoftonline.com/common';
const DONE = '<!doctype html><title>Brief</title><p>You can close this tab and return to Brief.</p>';

/**
 * An MSAL failure as Brief's error (D135). `code` is the AADSTS code from the message (or the server's first
 * error number), else MSAL's error code; `error` is always MSAL's error code (`invalid_grant`,
 * `interaction_required`, `no_tokens_found`, …), and `claims` the challenge InteractionRequiredAuthError carries.
 */
export function toMicrosoftAuthError(error: unknown): MicrosoftAuthError {
  if (error instanceof MicrosoftAuthError) return error;
  if (error instanceof AuthError) {
    // errorNo is typed string, but MSAL copies the server's error_codes[0] in, which is a number at runtime.
    const fields = error as { errorNo?: unknown; claims?: unknown };
    const errorNo =
      typeof fields.errorNo === 'number' || typeof fields.errorNo === 'string' ? String(fields.errorNo) : '';
    const aad = /AADSTS\d+/.exec(error.errorMessage ?? '')?.[0] ?? (/^\d+$/.test(errorNo) ? `AADSTS${errorNo}` : null);
    const claims = typeof fields.claims === 'string' && fields.claims ? fields.claims : null;
    const oauth = error.errorCode || 'unknown';
    return new MicrosoftAuthError(aad ?? oauth, claims, oauth);
  }
  return new MicrosoftAuthError('unknown');
}

function tokenResult(r: AuthenticationResult | null): MicrosoftTokenResult {
  if (!r?.account || !r.expiresOn) throw new MicrosoftAuthError('invalid_response');
  return {
    accessToken: r.accessToken,
    expiresAtMs: r.expiresOn.getTime(),
    tenantId: r.tenantId || r.account.tenantId,
    username: r.account.username,
    homeAccountId: r.account.homeAccountId,
    scopes: r.scopes,
  };
}

/**
 * MSAL's interactive sign-in takes no AbortSignal, so cancel and timeout race it (design Risks). The loser keeps
 * its loopback listening until the browser tab returns or Brief exits (7.0.1 sets no listener timer); its outcome
 * is handled here and discarded, so a late rejection is never unhandled.
 */
function bounded<T>(work: Promise<T>, signal: AbortSignal, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const settle = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    const stop = (code: string): void => {
      settle();
      reject(new MicrosoftAuthError(code));
    };
    const onAbort = (): void => stop('user_cancelled');
    const timer = setTimeout(() => stop('timed_out'), timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => {
        settle();
        resolve(value);
      },
      (error: unknown) => {
        settle();
        reject(toMicrosoftAuthError(error));
      },
    );
    if (signal.aborted) onAbort();
  });
}

export function createMsalAuth(
  clientId: string,
  openUrl: (url: string) => Promise<void>,
  timeoutMs: number,
): MicrosoftAuthPort {
  const client = (cache: string | null): PublicClientApplication => {
    const pca = new PublicClientApplication({ auth: { clientId, authority: AUTHORITY } });
    if (cache) pca.getTokenCache().deserialize(cache);
    return pca;
  };
  return {
    async interactive({ scopes, loginHint, prompt, cache, signal }) {
      try {
        const pca = client(cache);
        const r = await bounded(
          pca.acquireTokenInteractive({
            scopes: [...scopes],
            prompt,
            openBrowser: openUrl,
            successTemplate: DONE,
            errorTemplate: DONE,
            ...(loginHint ? { loginHint } : {}),
          }),
          signal,
          timeoutMs,
        );
        return { result: tokenResult(r), cache: pca.getTokenCache().serialize() };
      } catch (error) {
        throw toMicrosoftAuthError(error);
      }
    },
    async silent({ scopes, homeAccountId, cache, forceRefresh }) {
      try {
        const pca = client(cache);
        const account = await pca.getTokenCache().getAccountByHomeId(homeAccountId);
        if (!account) throw new MicrosoftAuthError('no_account_in_silent_flow');
        const r = await pca.acquireTokenSilent({ account, scopes: [...scopes], forceRefresh: !!forceRefresh });
        return { result: tokenResult(r), cache: pca.getTokenCache().serialize() };
      } catch (error) {
        throw toMicrosoftAuthError(error);
      }
    },
  };
}
