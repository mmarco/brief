/**
 * Gmail OAuth 2.0 — loopback redirect + PKCE + encrypted token store.
 * Pure Node (no Electron import) so every path is unit-testable; main
 * injects `safeStorage` through the `TokenCipher` port.
 *
 *   authorize()
 *     ├─ http server on 127.0.0.1:0  ──▶ redirect_uri = http://127.0.0.1:<port>/callback
 *     ├─ openUrl(consent URL with state + S256 code_challenge)      (browser)
 *     │        user consents ──▶ GET /callback?code=…&state=…  ◀────┘
 *     │        user declines ──▶ GET /callback?error=access_denied → GmailConsentDeclinedError
 *     │        signal aborted ──▶ GmailAuthCancelledError
 *     │        timeoutMs      ──▶ GmailAuthTimeoutError
 *     └─ POST oauth2.googleapis.com/token (code + code_verifier + client_secret)
 *              200 → GmailTokens          ≠200 → GmailTokenExchangeError
 *
 *   refreshIfNeeded()
 *     ├─ refresh token past refreshTokenExpiresAtMs → GmailAuthRevokedError (no network)
 *     ├─ access token still valid (skew 60s)         → unchanged
 *     ├─ POST /token grant_type=refresh_token  200   → new access token
 *     ├─                                        400 invalid_grant → GmailAuthRevokedError (terminal)
 *     └─                                        other → GmailTokenExchangeError (transient)
 *
 * Inc 12 review decisions: client id/secret are config (.env), tokens are
 * the only secret at rest (safeStorage-encrypted file). Google exposes
 * `refresh_token_expires_in` (7 days while the consent screen is in
 * Testing status) — stored so a dead token is reported without a round-trip.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * An error for a log line as its class and system code (`Error ENOENT`,
 * `TypeError ENOTFOUND`), never its message: a file-system message names a
 * path and a fetch failure can quote a provider (log-failure-origins D6).
 */
function classAndCode(err: unknown): string {
  const object =
    err !== null && typeof err === 'object'
      ? (err as { name?: unknown; code?: unknown; cause?: { code?: unknown } })
      : {};
  const name = typeof object.name === 'string' && /^[A-Za-z_$][\w$]{0,63}$/.test(object.name) ? object.name : 'Error';
  const raw = typeof object.code === 'string' ? object.code : object.cause?.code;
  return typeof raw === 'string' && /^[A-Z][A-Z0-9_]{1,31}$/.test(raw) ? `${name} ${raw}` : name;
}

/**
 * The service scopes of Brief's one Google sign-in: the four read-only
 * sources, plus Gmail's compose scope, which lets Brief save drafts and send
 * (it is a permission on the Gmail source, not a source of its own). Identity
 * scopes allow Contacts-only grants to be attributed without asking Gmail or
 * Calendar.
 */
export const GOOGLE_SCOPES = {
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.readonly',
  contacts: 'https://www.googleapis.com/auth/contacts.readonly',
  drive: 'https://www.googleapis.com/auth/drive.readonly',
  gmailCompose: 'https://www.googleapis.com/auth/gmail.compose',
  /**
   * Star sync (complete-uat-ws03-chat-threads-stars D7): lets Brief add or remove the STARRED label on a message the
   * user stars. Requested with the account's other Google permissions;
   * the star writer's exact-command allowlist is what confines it to that one label.
   */
  gmailModify: 'https://www.googleapis.com/auth/gmail.modify',
} as const;
export type GoogleScopeName = keyof typeof GOOGLE_SCOPES;
export const GOOGLE_IDENTITY_SCOPES = ['openid', 'email'] as const;
/**
 * What every Google consent asks for: all four services and Gmail sending in
 * one flow, so a reconnect always asks again for everything the account
 * already shares (without `include_granted_scopes`, a scope left out is a
 * scope lost). The user may still untick any of them on Google's screen.
 */
export const GOOGLE_SIGN_IN_SCOPES: readonly string[] = [
  GOOGLE_SCOPES.gmail,
  GOOGLE_SCOPES.calendar,
  GOOGLE_SCOPES.contacts,
  GOOGLE_SCOPES.drive,
  GOOGLE_SCOPES.gmailCompose,
  GOOGLE_SCOPES.gmailModify,
  ...GOOGLE_IDENTITY_SCOPES,
];
/**
 * All Google consent paths share the same declared scopes, including star sync.
 */
export function googleConsentScopes(): readonly string[] {
  return GOOGLE_SIGN_IN_SCOPES;
}
/** Stored only after a verified interactive consent using the bundled permissions. */
export const GOOGLE_CONSENT_REVISION = 1;
/** Google can spell the email grant in either of these equivalent forms. */
export function hasGoogleIdentityScopes(tokens: Pick<GmailTokens, 'scope'>): boolean {
  const scopes = new Set(tokens.scope.split(/\s+/));
  return scopes.has('openid') && (scopes.has('email') || scopes.has('https://www.googleapis.com/auth/userinfo.email'));
}
/** The scope a stored credential from before Google Calendar holds. */
export const GMAIL_SCOPES = [GOOGLE_SCOPES.gmail] as const;
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
/** Where the user can revoke Brief's grant by hand (Disconnect surfaces it). */
export const GOOGLE_PERMISSIONS_PAGE = 'https://myaccount.google.com/permissions';
export const DEFAULT_AUTH_TIMEOUT_MS = 5 * 60 * 1000;
const ACCESS_TOKEN_SKEW_MS = 60 * 1000;
/** Google always sends `expires_in`; this only guards a malformed response. */
const DEFAULT_ACCESS_TOKEN_TTL_S = 3600;

/** Constant-time string compare for the OAuth `state` (the only value gating the loopback callback). */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export interface GmailCredentials {
  clientId: string;
  clientSecret: string;
}

export interface GmailTokens {
  accessToken: string;
  refreshToken: string;
  /** Unix ms when `accessToken` stops working. */
  expiresAtMs: number;
  /** Unix ms when the refresh token itself dies (Testing-status apps: 7 days); null if Google didn't say. */
  refreshTokenExpiresAtMs: number | null;
  scope: string;
}

/** Two-method port over Electron's safeStorage (or an identity cipher in tests). */
export interface TokenCipher {
  encrypt(plain: string): Buffer;
  decrypt(buf: Buffer): string;
}

/** Test/dev cipher: no encryption. Never wire this in production. */
export const identityCipher: TokenCipher = {
  encrypt: (plain) => Buffer.from(plain, 'utf8'),
  decrypt: (buf) => buf.toString('utf8'),
};

export type FetchImpl = typeof fetch;

// ─── errors ────────────────────────────────────────────────────────────────

/** Terminal: refresh token expired or the user revoked access. Reconnect required. */
export class GmailAuthRevokedError extends Error {
  constructor(reason: string) {
    super(`Google access expired or revoked — click Reconnect (${reason})`);
    this.name = 'GmailAuthRevokedError';
  }
}
export class GmailConsentDeclinedError extends Error {
  constructor(googleError: string) {
    super(`Consent declined (${googleError})`);
    this.name = 'GmailConsentDeclinedError';
  }
}
export class GmailAuthTimeoutError extends Error {
  constructor() {
    super('Sign-in timed out — no response from the browser');
    this.name = 'GmailAuthTimeoutError';
  }
}
export class GmailAuthCancelledError extends Error {
  constructor() {
    super('Sign-in cancelled');
    this.name = 'GmailAuthCancelledError';
  }
}
/** Non-200 from the token endpoint other than invalid_grant (wrong secret, 5xx, offline). */
export class GmailTokenExchangeError extends Error {
  readonly status: number;
  readonly body: unknown;
  constructor(status: number, body: unknown) {
    const desc =
      body && typeof body === 'object' && 'error' in body
        ? `${String((body as { error: unknown }).error)}${
            'error_description' in body ? `: ${String((body as { error_description: unknown }).error_description)}` : ''
          }`
        : `HTTP ${status}`;
    super(`Google token endpoint ${status} — ${desc}`);
    this.name = 'GmailTokenExchangeError';
    this.status = status;
    this.body = body;
  }
}

// ─── token store ───────────────────────────────────────────────────────────

/**
 * The single credential file every build before multiple Google accounts
 * wrote. Read only to adopt it as one account's credential
 * (src/main/google/googleCredentialAdoption.ts); nothing writes it any more.
 */
export function tokenPath(stateDir: string): string {
  return join(stateDir, 'gmail-tokens.bin');
}

interface StoredTokens extends GmailTokens {
  version: 1;
}
/** One Google account's credential (add-multiple-google-accounts, design Decision 1). */
interface StoredAccountTokens extends GmailTokens {
  version: 2;
  account: string;
  consentRevision?: number;
}

/** Decrypt and shape-check a token file; null (with a warning) when anything is off. Never throws. */
function readTokenFile(
  p: string,
  cipher: TokenCipher,
  version: 1 | 2,
): (GmailTokens & { account?: string; consentRevision?: number }) | null {
  if (!existsSync(p)) return null;
  try {
    const plain = cipher.decrypt(readFileSync(p));
    const raw = JSON.parse(plain) as Partial<StoredTokens | StoredAccountTokens>;
    if (
      raw.version !== version ||
      typeof raw.accessToken !== 'string' ||
      typeof raw.refreshToken !== 'string' ||
      typeof raw.expiresAtMs !== 'number' ||
      typeof raw.scope !== 'string' ||
      (version === 2 && typeof (raw as Partial<StoredAccountTokens>).account !== 'string')
    ) {
      console.warn('[gmail-auth] token file has unexpected shape; treating as missing');
      return null;
    }
    return {
      accessToken: raw.accessToken,
      refreshToken: raw.refreshToken,
      expiresAtMs: raw.expiresAtMs,
      refreshTokenExpiresAtMs: typeof raw.refreshTokenExpiresAtMs === 'number' ? raw.refreshTokenExpiresAtMs : null,
      scope: raw.scope,
      ...(version === 2 ? { account: (raw as StoredAccountTokens).account } : {}),
      ...(version === 2 &&
      Number.isSafeInteger((raw as StoredAccountTokens).consentRevision) &&
      (raw as StoredAccountTokens).consentRevision! > 0
        ? { consentRevision: (raw as StoredAccountTokens).consentRevision! }
        : {}),
    };
  } catch (err) {
    console.warn('[gmail-auth] token file unreadable; treating as missing:', classAndCode(err));
    return null;
  }
}

/** Missing file → null. Corrupt / undecryptable file → null + warning (never throws). The legacy single file only. */
export function loadTokens(stateDir: string, cipher: TokenCipher): GmailTokens | null {
  const read = readTokenFile(tokenPath(stateDir), cipher, 1);
  if (!read) return null;
  const { account: _account, consentRevision: _revision, ...tokens } = read;
  return tokens;
}

export function deleteTokens(stateDir: string): void {
  const p = tokenPath(stateDir);
  if (existsSync(p)) unlinkSync(p);
}

// ─── per-account token store ───────────────────────────────────────────────

const ACCOUNT_DIR = 'google-accounts';

/** The directory holding one encrypted file per Google account. */
export function accountTokenDir(stateDir: string): string {
  return join(stateDir, ACCOUNT_DIR);
}
/**
 * `<stateDir>/google-accounts/<sha256(key)>.bin`. The hash keeps plus tags and
 * unusual local parts out of path rules; the address itself is inside the
 * encrypted payload, and `loadAccountTokens` checks it.
 */
export function accountTokenPath(stateDir: string, key: string): string {
  return join(accountTokenDir(stateDir), `${createHash('sha256').update(key).digest('hex')}.bin`);
}
/** The account's credential, or null when missing, unreadable or filed under another account. */
export function loadAccountTokens(stateDir: string, cipher: TokenCipher, key: string): GmailTokens | null {
  const read = readTokenFile(accountTokenPath(stateDir, key), cipher, 2);
  if (!read) return null;
  if (read.account !== key) {
    console.warn('[gmail-auth] token file belongs to another account; treating as missing');
    return null;
  }
  const { account: _account, consentRevision: _revision, ...tokens } = read;
  return tokens;
}
/** Metadata stays outside provider tokens; legacy credentials require a review. */
export function accountConsentRevision(stateDir: string, cipher: TokenCipher, key: string): number {
  const read = readTokenFile(accountTokenPath(stateDir, key), cipher, 2);
  return read?.account === key ? (read.consentRevision ?? 0) : 0;
}
export function saveAccountTokens(
  stateDir: string,
  cipher: TokenCipher,
  key: string,
  tokens: GmailTokens,
  consentRevision?: number,
): void {
  const dir = accountTokenDir(stateDir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const revision = consentRevision ?? accountConsentRevision(stateDir, cipher, key);
  const stored: StoredAccountTokens = {
    version: 2,
    account: key,
    ...tokens,
    ...(revision > 0 ? { consentRevision: revision } : {}),
  };
  writeFileAtomic(accountTokenPath(stateDir, key), cipher.encrypt(JSON.stringify(stored)), 0o600);
}
/** File existence only: checking never decrypts, so it never meets a Keychain prompt. */
export function accountTokensExist(stateDir: string, key: string): boolean {
  return existsSync(accountTokenPath(stateDir, key));
}
export function deleteAccountTokens(stateDir: string, key: string): void {
  const p = accountTokenPath(stateDir, key);
  if (existsSync(p)) unlinkSync(p);
}
/** tmp + rename so a crash mid-write never leaves a half-written (unreadable) file. */
export function writeFileAtomic(path: string, data: Buffer | string, mode?: number): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, data, mode !== undefined ? { mode } : {});
  renameSync(tmp, path);
}

// ─── PKCE + URL ────────────────────────────────────────────────────────────

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function makePkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(48));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export type GooglePrompt = 'consent' | 'select_account consent';

export function buildAuthUrl(input: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  authUrl?: string;
  /** Defaults to the declared account scopes, including compose and star sync. */
  scopes?: readonly string[];
  /** The account Google should preselect when a scope is added to an existing credential. */
  loginHint?: string;
  /**
   * `consent` (default) or, for Add Google account, `select_account consent`:
   * Google shows its account chooser instead of reusing the browser's
   * signed-in account.
   */
  prompt?: GooglePrompt;
}): string {
  const url = new URL(input.authUrl ?? GOOGLE_AUTH_URL);
  url.searchParams.set('client_id', input.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', (input.scopes ?? GOOGLE_SIGN_IN_SCOPES).join(' '));
  url.searchParams.set('code_challenge', input.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', input.state);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', input.prompt ?? 'consent');
  // Never `include_granted_scopes`: Google would merge any scope this client was
  // ever granted (a probe saw full `mail.google.com` access arrive that way)
  // into Brief's credential. Every sign-in requests only the declared scopes.
  if (input.loginHint) url.searchParams.set('login_hint', input.loginHint);
  return url.toString();
}

/**
 * The named Google scopes a credential holds, from its stored `scope` string.
 * Google may grant only part of what was asked on its consent screen.
 */
export function grantedScopes(tokens: Pick<GmailTokens, 'scope'>): Set<GoogleScopeName> {
  const held = new Set(tokens.scope.split(/\s+/).filter((s) => s.length > 0));
  const out = new Set<GoogleScopeName>();
  for (const [name, url] of Object.entries(GOOGLE_SCOPES) as Array<[GoogleScopeName, string]>)
    if (held.has(url)) out.add(name);
  return out;
}
export function hasGoogleScope(tokens: Pick<GmailTokens, 'scope'>, name: GoogleScopeName): boolean {
  return grantedScopes(tokens).has(name);
}

// ─── token endpoint ────────────────────────────────────────────────────────

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  scope?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

async function postToken(
  fetchImpl: FetchImpl,
  tokenUrl: string,
  form: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ status: number; body: TokenResponse }> {
  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
    ...(signal ? { signal } : {}),
  });
  const text = await res.text();
  let body: TokenResponse = {};
  try {
    body = JSON.parse(text) as TokenResponse;
  } catch {
    body = { error: 'invalid_response', error_description: text.slice(0, 200) };
  }
  return { status: res.status, body };
}

/** Build GmailTokens from a token-endpoint body; keeps `previous` refresh token when absent. */
export function tokensFromResponse(body: TokenResponse, nowMs: number, previous?: GmailTokens): GmailTokens {
  const accessToken = body.access_token;
  const refreshToken = body.refresh_token ?? previous?.refreshToken;
  if (!accessToken || !refreshToken) {
    throw new GmailTokenExchangeError(200, {
      error: 'missing_tokens',
      error_description: 'response lacked access_token/refresh_token',
    });
  }
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : DEFAULT_ACCESS_TOKEN_TTL_S;
  const refreshExpiresIn = body.refresh_token_expires_in;
  return {
    accessToken,
    refreshToken,
    expiresAtMs: nowMs + expiresIn * 1000,
    refreshTokenExpiresAtMs:
      typeof refreshExpiresIn === 'number'
        ? nowMs + refreshExpiresIn * 1000
        : (previous?.refreshTokenExpiresAtMs ?? null),
    // A missing initial grant report cannot prove that every requested scope
    // was granted. A refresh without a scope report retains the old grant.
    scope: body.scope ?? previous?.scope ?? '',
  };
}

export interface AuthorizeOptions {
  credentials: GmailCredentials;
  /** Opens the consent URL in the user's browser (main passes shell.openExternal). */
  openUrl: (url: string) => void | Promise<void>;
  fetchImpl?: FetchImpl;
  signal?: AbortSignal;
  timeoutMs?: number;
  nowMs?: () => number;
  /** Test seams. */
  authUrl?: string;
  tokenUrl?: string;
  /** Called with the redirect URI once the loopback server is listening (tests). */
  onListening?: (redirectUri: string) => void;
  /** Defaults to read-only service scopes plus minimal identity scopes. */
  scopes?: readonly string[];
  /** Preselect this account when adding a scope to an existing credential. */
  loginHint?: string;
  /** `select_account consent` for Add Google account; `consent` otherwise. */
  prompt?: GooglePrompt;
}

export async function authorize(opts: AuthorizeOptions): Promise<GmailTokens> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const nowMs = opts.nowMs ?? Date.now;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
  if (opts.signal?.aborted) throw new GmailAuthCancelledError();

  const { verifier, challenge } = makePkce();
  const state = b64url(randomBytes(16));

  const { server, redirectUri, code } = await startLoopback({ state, signal: opts.signal, timeoutMs });
  try {
    opts.onListening?.(redirectUri);
    await opts.openUrl(
      buildAuthUrl({
        clientId: opts.credentials.clientId,
        redirectUri,
        state,
        codeChallenge: challenge,
        ...(opts.authUrl ? { authUrl: opts.authUrl } : {}),
        ...(opts.scopes ? { scopes: opts.scopes } : {}),
        ...(opts.loginHint ? { loginHint: opts.loginHint } : {}),
        ...(opts.prompt ? { prompt: opts.prompt } : {}),
      }),
    );
    const authCode = await code;
    const { status, body } = await postToken(
      fetchImpl,
      opts.tokenUrl ?? GOOGLE_TOKEN_URL,
      {
        code: authCode,
        client_id: opts.credentials.clientId,
        client_secret: opts.credentials.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      },
      opts.signal,
    );
    if (opts.signal?.aborted) throw new GmailAuthCancelledError();
    if (status !== 200) throw new GmailTokenExchangeError(status, body);
    return tokensFromResponse(body, nowMs());
  } catch (error) {
    if (opts.signal?.aborted) throw new GmailAuthCancelledError();
    throw error;
  } finally {
    server.close();
  }
}

export async function refreshIfNeeded(
  tokens: GmailTokens,
  credentials: GmailCredentials,
  fetchImpl: FetchImpl = fetch,
  nowMs: number = Date.now(),
  tokenUrl: string = GOOGLE_TOKEN_URL,
  signal?: AbortSignal,
): Promise<GmailTokens> {
  signal?.throwIfAborted();
  if (tokens.refreshTokenExpiresAtMs !== null && nowMs >= tokens.refreshTokenExpiresAtMs) {
    throw new GmailAuthRevokedError('refresh token expired');
  }
  if (nowMs + ACCESS_TOKEN_SKEW_MS < tokens.expiresAtMs) return tokens;
  const { status, body } = await postToken(
    fetchImpl,
    tokenUrl,
    {
      refresh_token: tokens.refreshToken,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      grant_type: 'refresh_token',
    },
    signal,
  );
  if (status === 400 && body.error === 'invalid_grant') {
    throw new GmailAuthRevokedError(body.error_description ?? 'invalid_grant');
  }
  if (status !== 200) throw new GmailTokenExchangeError(status, body);
  return tokensFromResponse(body, nowMs, tokens);
}

/** Best-effort revoke; never throws (Disconnect must succeed offline). Returns true on 200. */
export async function revokeToken(
  tokens: GmailTokens,
  fetchImpl: FetchImpl = fetch,
  revokeUrl: string = GOOGLE_REVOKE_URL,
): Promise<boolean> {
  try {
    const res = await fetchImpl(revokeUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: tokens.refreshToken }).toString(),
    });
    // Reported apart from the local disconnect, which never waits on Google.
    if (res.status !== 200)
      console.warn(
        `[gmail-auth] revoke returned HTTP ${res.status} (local disconnect unaffected; revoke at Google's permissions page)`,
      );
    return res.status === 200;
  } catch (err) {
    console.warn('[gmail-auth] revoke failed (continuing with local disconnect):', classAndCode(err));
    return false;
  }
}

// ─── loopback server ───────────────────────────────────────────────────────

async function startLoopback(input: {
  state: string;
  signal?: AbortSignal | undefined;
  timeoutMs: number;
}): Promise<{ server: Server; redirectUri: string; code: Promise<string> }> {
  let resolveCode!: (c: string) => void;
  let rejectCode!: (e: Error) => void;
  const code = new Promise<string>((res, rej) => {
    resolveCode = res;
    rejectCode = rej;
  });
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (u.pathname !== '/callback') {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    // `state` is validated BEFORE anything else (RFC 8252 §8.10): a stray
    // local process or a web page probing 127.0.0.1:<port>/callback must not
    // be able to abort the sign-in or inject text into the error pill.
    const state = u.searchParams.get('state');
    if (state === null || !safeEqual(state, input.state)) {
      // Wrong/forged state: refuse but keep waiting for the real callback.
      res.writeHead(400, { 'content-type': 'text/plain' }).end('state mismatch');
      return;
    }
    const err = u.searchParams.get('error');
    if (err) {
      res
        .writeHead(200, { 'content-type': 'text/html' })
        .end(page('Brief: Google sign-in was cancelled. You can close this tab.'));
      rejectCode(new GmailConsentDeclinedError(sanitizeErrorCode(err)));
      return;
    }
    const c = u.searchParams.get('code');
    if (!c) {
      res.writeHead(400, { 'content-type': 'text/plain' }).end('missing code');
      return;
    }
    res
      .writeHead(200, { 'content-type': 'text/html' })
      .end(page('Brief: Google connected. You can close this tab and return to Brief.'));
    resolveCode(c);
  });

  const redirectUri = await new Promise<string>((res, rej) => {
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        rej(new Error('loopback server has no port'));
        return;
      }
      res(`http://127.0.0.1:${addr.port}/callback`);
    });
  });

  const timer = setTimeout(() => rejectCode(new GmailAuthTimeoutError()), input.timeoutMs);
  const onAbort = (): void => rejectCode(new GmailAuthCancelledError());
  input.signal?.addEventListener('abort', onAbort, { once: true });
  void code
    .finally(() => {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onAbort);
    })
    .catch(() => undefined);

  return { server, redirectUri, code };
}

/** Google error codes are short snake_case tokens; anything else is clipped. */
function sanitizeErrorCode(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64);
  return cleaned.length > 0 ? cleaned : 'unknown_error';
}

function page(text: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Brief</title><body style="font:16px -apple-system,system-ui;padding:2rem">${text}</body>`;
}

/**
 * Which stored credential a refresh began from: a SHA-256 of its refresh
 * token. A worker reports it with every refreshed token pair so main stores
 * the pair only if that credential is still the stored one. Never logged.
 */
export function credentialBasis(tokens: Pick<GmailTokens, 'refreshToken'>): string {
  return createHash('sha256').update(tokens.refreshToken).digest('hex');
}
