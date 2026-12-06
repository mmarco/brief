/**
 * The port between Brief and Microsoft sign-in (D134–D136). `msalAuth.ts` is the only MSAL importer and
 * implements it; the dev fixture implements it without a network. A cache string is the MSAL token cache,
 * kept only through `credentialStore.ts`.
 */
export interface MicrosoftTokenResult {
  accessToken: string;
  expiresAtMs: number;
  tenantId: string;
  username: string;
  homeAccountId: string;
  scopes: string[];
}

export interface MicrosoftAuthPort {
  interactive(o: {
    scopes: readonly string[];
    loginHint?: string;
    prompt: 'select_account' | 'consent';
    cache: string | null;
    signal: AbortSignal;
  }): Promise<{ result: MicrosoftTokenResult; cache: string }>;
  silent(o: {
    scopes: readonly string[];
    homeAccountId: string;
    cache: string;
    forceRefresh?: boolean;
  }): Promise<{ result: MicrosoftTokenResult; cache: string }>;
}

/**
 * A refusal from Microsoft's identity platform. `code` is its AADSTS code when one came, else the OAuth error;
 * `error` is the OAuth error MSAL reported (`invalid_grant`, `interaction_required`, …), and `claims` the claims
 * challenge when one came. Both codes are kept because Azure AD puts an AADSTS code on almost every refusal.
 */
export class MicrosoftAuthError extends Error {
  constructor(
    readonly code: string,
    readonly claims: string | null = null,
    readonly error: string = code,
  ) {
    super(code);
    this.name = 'MicrosoftAuthError';
  }
}
