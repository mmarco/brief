/**
 * Brief's Google sign-ins, one per Google account (add-multiple-google-accounts;
 * before it, decision 1 of openspec/changes/archive/2026-09-19-google-calendar-source-storage
 * held one per profile). Each Google account's Gmail, Calendar and Contacts
 * share that account's credential. The single owner of consent, the stored
 * credentials, scope checks, account verification, the refresh fence and the
 * adoption of the one credential older builds stored. No Electron import:
 * main supplies the cipher (safeStorage), the consent flow and account
 * verifiers, so the rules are tested without a browser or the Keychain.
 *
 * Credentials live one file per account (auth.ts `accountTokenPath`). Every
 * method that touches one takes the account key: the verified address,
 * trimmed and lowercased.
 */
import {
  GOOGLE_SIGN_IN_SCOPES,
  GOOGLE_CONSENT_REVISION,
  accountConsentRevision,
  googleConsentScopes,
  GmailAuthCancelledError,
  GmailAuthRevokedError,
  GmailConsentDeclinedError,
  accountTokensExist,
  credentialBasis,
  deleteAccountTokens,
  deleteTokens,
  grantedScopes,
  hasGoogleIdentityScopes,
  loadAccountTokens,
  loadTokens,
  revokeToken,
  saveAccountTokens,
  tokenPath,
  type FetchImpl,
  type GmailTokens,
  type GooglePrompt,
  type GoogleScopeName,
  type TokenCipher,
} from '../../connectors/gmail/auth';
import { existsSync } from 'node:fs';
import { googleAccountKey } from '../../source/accountKeys';

/** The address a credential belongs to, and the credential as the check left it (possibly refreshed). */
export interface VerifiedAccount {
  address: string;
  tokens: GmailTokens;
}
export type AccountVerifier = (tokens: GmailTokens, signal: AbortSignal) => Promise<VerifiedAccount>;

export interface GoogleConnectionDeps {
  stateDir: () => string;
  /** safeStorage in the app, the identity cipher in fixtures; null when encryption is unavailable. */
  cipher: () => TokenCipher | null;
  /** Google's consent screen (auth.authorize), or the fixture. */
  consent: (opts: {
    scopes: readonly string[];
    loginHint?: string;
    prompt?: GooglePrompt;
    signal: AbortSignal;
  }) => Promise<GmailTokens>;
  /** New grants use UserInfo; old credentials fall back to their granted API. */
  verify: { identity: AccountVerifier; calendar: AccountVerifier; gmail: AccountVerifier };
  fetchImpl: () => FetchImpl;
  log: (line: string) => void;
}

/** Adding a scope returned another Google account; nothing changed. */
export class GoogleAccountMismatchError extends Error {
  constructor() {
    super(
      'Google signed in to a different account than the one you chose. Nothing was changed; sign in with the same account.',
    );
    this.name = 'GoogleAccountMismatchError';
  }
}
export class GoogleEncryptionUnavailableError extends Error {
  constructor() {
    super('Encrypted storage is unavailable on this Mac, so Brief cannot keep a Google sign-in.');
    this.name = 'GoogleEncryptionUnavailableError';
  }
}
const SCOPE_LABEL: Record<GoogleScopeName, string> = {
  gmail: 'Gmail',
  calendar: 'Google Calendar',
  contacts: 'Google Contacts',
  drive: 'Google Drive',
  gmailCompose: 'Gmail sending',
  gmailModify: 'Gmail star sync',
};
/** A new grant left out a service the held credential has; the held one is kept. */
export class GoogleScopeLossError extends Error {
  constructor(readonly missing: readonly GoogleScopeName[]) {
    super(
      `Google did not grant ${missing.map((name) => SCOPE_LABEL[name]).join(', ')}, which this account already shares with Brief. Your existing connection was kept; grant access again and leave every service ticked.`,
    );
    this.name = 'GoogleScopeLossError';
  }
}
/**
 * The services `held` has and `next` lacks. Star sync (`gmailModify`) is not a service the guard keeps: a consent that
 * withholds it (the user unticked it) is saved, and the account's later star writes show Not synced with
 * Review Google permissions (message-stars "Star sync is allowed per account").
 */
function lostScopes(held: GmailTokens, next: GmailTokens): GoogleScopeName[] {
  const granted = grantedScopes(next);
  return [...grantedScopes(held)].filter((name) => name !== 'gmailModify' && !granted.has(name));
}
/** Another Google sign-in is waiting for the browser (one consent at a time). */
export class GoogleSignInInProgressError extends Error {
  constructor() {
    super('A Google sign-in is already in progress. Finish or cancel it first.');
    this.name = 'GoogleSignInInProgressError';
  }
}

export interface SignInResult {
  /** The verified account key (trimmed, lowercased). */
  account: string;
  tokens: GmailTokens;
  granted: Set<GoogleScopeName>;
  /** True when this consent created the account's credential; false when it already existed or a scope was added. */
  fresh: boolean;
  /** True when Google's consent screen was shown (every service asked for); false when the held credential sufficed. */
  asked: boolean;
}

/**
 * Whether a sign-in may still install a credential for `key` (no pending
 * Disconnect of that account, the database is open). `null` before the
 * account is known (Add Google account, before verification).
 */
export type CanConnect = (key: string | null) => boolean;

export class GoogleConnection {
  /** Per-account generation: forget(key) moves it, fencing that account's in-flight sign-in. */
  private readonly generations = new Map<string, number>();
  private consentQueue: Promise<void> = Promise.resolve();
  private consentPending = false;
  constructor(private readonly deps: GoogleConnectionDeps) {}

  private generation(key: string): number {
    return this.generations.get(key) ?? 0;
  }

  /** Whether the account's credential file exists. Checked before the cipher so a user who never signed in never meets a Keychain prompt. */
  exists(key: string): boolean {
    return accountTokensExist(this.deps.stateDir(), key);
  }
  load(key: string): GmailTokens | null {
    if (!this.exists(key)) return null;
    const cipher = this.deps.cipher();
    return cipher ? loadAccountTokens(this.deps.stateDir(), cipher, key) : null;
  }
  granted(key: string): Set<GoogleScopeName> {
    const tokens = this.load(key);
    return tokens ? grantedScopes(tokens) : new Set();
  }
  needsConsentReview(key: string): boolean {
    if (!this.exists(key)) return false;
    const cipher = this.deps.cipher();
    return !cipher || accountConsentRevision(this.deps.stateDir(), cipher, key) < GOOGLE_CONSENT_REVISION;
  }
  private save(key: string, tokens: GmailTokens, reviewed = false): void {
    const cipher = this.deps.cipher();
    if (!cipher) throw new GoogleEncryptionUnavailableError();
    saveAccountTokens(this.deps.stateDir(), cipher, key, tokens, reviewed ? GOOGLE_CONSENT_REVISION : undefined);
  }
  /** Remove one account's local credential (Disconnect, revoked grant). Other accounts are untouched. */
  forget(key: string): void {
    this.generations.set(key, this.generation(key) + 1);
    deleteAccountTokens(this.deps.stateDir(), key);
  }
  /** Best effort; never throws. False when Google could not be told. */
  revoke(tokens: GmailTokens): Promise<boolean> {
    return revokeToken(tokens, this.deps.fetchImpl());
  }
  /** Whether a Google sign-in is waiting for the browser (Settings refuses a second one). */
  signInPending(): boolean {
    return this.consentPending;
  }

  /** Identity grant first, with API-only compatibility for older credentials. */
  async verify(tokens: GmailTokens, signal: AbortSignal): Promise<VerifiedAccount> {
    const scopes = grantedScopes(tokens);
    const verifier = hasGoogleIdentityScopes(tokens)
      ? this.deps.verify.identity
      : scopes.has('calendar')
        ? this.deps.verify.calendar
        : scopes.has('gmail')
          ? this.deps.verify.gmail
          : null;
    if (!verifier) throw new Error('Google account identity is unavailable; reconnect with email access.');
    const verified = await verifier(tokens, signal);
    return { address: googleAccountKey(verified.address), tokens: verified.tokens };
  }

  // ─── the credential older builds stored (design Decision 9) ──────────────

  /** Whether the single credential file older builds wrote is still unassigned. */
  hasLegacy(): boolean {
    return existsSync(tokenPath(this.deps.stateDir()));
  }
  /**
   * Boot: file the legacy credential as `key`'s, when the database already
   * says which account it belongs to. Copy first, then delete: a crash in
   * between leaves both files and the next launch finishes, idempotently.
   * An account that already has its own credential keeps it.
   */
  adoptLegacyAs(key: string): boolean {
    if (!this.hasLegacy()) return false;
    const cipher = this.deps.cipher();
    if (!cipher) return false;
    const legacy = loadTokens(this.deps.stateDir(), cipher);
    if (legacy && !this.exists(key)) this.save(key, legacy);
    deleteTokens(this.deps.stateDir());
    this.deps.log(
      legacy
        ? '[google] adopted the stored credential for its account'
        : '[google] dropped an unreadable stored credential',
    );
    return legacy !== null;
  }
  /**
   * Sign-in: ask Google whose the unassigned legacy credential is and file it
   * there. A revoked credential is deleted; one for an account that already
   * has its own credential is deleted locally without revocation (the two may
   * share a grant). A network failure leaves it for the next sign-in.
   */
  private async adoptLegacyByVerification(signal: AbortSignal): Promise<void> {
    if (!this.hasLegacy()) return;
    const cipher = this.deps.cipher();
    if (!cipher) return;
    const legacy = loadTokens(this.deps.stateDir(), cipher);
    if (!legacy) {
      deleteTokens(this.deps.stateDir());
      return;
    }
    let verified: VerifiedAccount;
    try {
      verified = await this.verify(legacy, signal);
    } catch (error) {
      if (error instanceof GmailAuthRevokedError) {
        deleteTokens(this.deps.stateDir());
        this.deps.log('[google] the stored credential was revoked; removed it');
      }
      signal.throwIfAborted();
      return;
    }
    signal.throwIfAborted();
    if (!this.exists(verified.address)) this.save(verified.address, verified.tokens);
    deleteTokens(this.deps.stateDir());
    this.deps.log('[google] adopted the stored credential for its verified account');
  }

  // ─── sign-in ──────────────────────────────────────────────────────────────

  /** One consent at a time, across every account. */
  private async serial<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
    const previous = this.consentQueue;
    let release = (): void => {};
    this.consentQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      signal.throwIfAborted();
      return await run();
    } finally {
      release();
    }
  }

  /**
   * Add Google account: Google's account chooser (`select_account`), every
   * service scope (Gmail sending included) plus identity, no login hint. A new verified
   * account is saved as fresh; an account Brief already holds is a reconnect
   * of that account, replacing its credential only when no granted scope is lost.
   */
  async addAccount(signal: AbortSignal, canConnect: CanConnect = () => true): Promise<SignInResult> {
    return this.serial(signal, async () => {
      if (!this.deps.cipher()) throw new GoogleEncryptionUnavailableError();
      if (!canConnect(null)) throw new GmailAuthCancelledError();
      await this.adoptLegacyByVerification(signal);
      const before = new Map(this.generations);
      const next = await this.consentOnce({ scopes: GOOGLE_SIGN_IN_SCOPES, prompt: 'select_account consent', signal });
      if (!canConnect(null) || signal.aborted) {
        void this.revoke(next);
        throw new GmailAuthCancelledError();
      }
      if (grantedScopes(next).size === 0) {
        void this.revoke(next);
        throw new GmailConsentDeclinedError('no_scopes_granted');
      }
      const verified = await this.verify(next, signal);
      const key = verified.address;
      const stored = this.load(key);
      if (!canConnect(key) || signal.aborted || this.generation(key) !== (before.get(key) ?? 0)) {
        // As above: a held account's grant is never revoked from here.
        if (!stored) void this.revoke(verified.tokens);
        throw new GmailAuthCancelledError();
      }
      const lost = stored ? lostScopes(stored, verified.tokens) : [];
      if (lost.length) {
        // Do not revoke the returned credential here: it could share the old grant.
        this.deps.log(`[google] a new grant left out ${lost.sort().join(',')}; kept the existing credential`);
        throw new GoogleScopeLossError(lost);
      }
      this.save(key, verified.tokens, true);
      const granted = grantedScopes(verified.tokens);
      this.deps.log(
        `[google] credential ${stored ? 'updated' : 'saved'} for an account; granted ${[...granted].sort().join(',')}`,
      );
      return { account: key, tokens: verified.tokens, granted, fresh: stored === null, asked: true };
    });
  }

  /**
   * Make sure `key`'s credential holds `scope`, asking Google only when it does not:
   * - no credential for `key`: consent for every service scope with `key` as
   *   the login hint, which must verify as `key`;
   * - a credential without `scope`: consent again for every scope (Grant access
   *   to all), for the same account; a different account is rejected and its
   *   new grant revoked;
   * - a credential with `scope`: nothing to ask.
   * The result says which scopes Google granted and whether it asked.
   */
  async ensureScope(
    key: string,
    scope: GoogleScopeName,
    signal: AbortSignal,
    canConnect: CanConnect = () => true,
    forceConsent = false,
  ): Promise<SignInResult> {
    const generation = this.generation(key);
    return this.serial(signal, async () => {
      if (!canConnect(key) || generation !== this.generation(key)) throw new GmailAuthCancelledError();
      return this.ensureScopeSerial(key, scope, signal, canConnect, forceConsent);
    });
  }

  /** The account's explicit Grant access to all, including one-time review. */
  ensurePermissions(key: string, signal: AbortSignal, canConnect: CanConnect = () => true): Promise<SignInResult> {
    return this.ensureScope(key, 'gmailModify', signal, canConnect, true);
  }

  private async ensureScopeSerial(
    key: string,
    scope: GoogleScopeName,
    signal: AbortSignal,
    canConnect: CanConnect,
    forceConsent: boolean,
  ): Promise<SignInResult> {
    if (!this.deps.cipher()) throw new GoogleEncryptionUnavailableError();
    await this.adoptLegacyByVerification(signal);
    const generation = this.generation(key);
    const stored = this.load(key);
    if (!forceConsent && stored && grantedScopes(stored).has(scope)) {
      const current = await this.verify(stored, signal);
      this.requireCurrent(key, stored, generation, signal, canConnect);
      if (current.address !== key) throw new GoogleAccountMismatchError();
      if (current.tokens !== stored) this.save(key, current.tokens);
      return {
        account: key,
        tokens: current.tokens,
        granted: grantedScopes(current.tokens),
        fresh: false,
        asked: false,
      };
    }
    this.requireCurrent(key, stored, generation, signal, canConnect);
    const next = await this.consentOnce({ scopes: googleConsentScopes(), loginHint: key, signal });
    if (
      !canConnect(key) ||
      signal.aborted ||
      this.generation(key) !== generation ||
      !this.isSameCredential(key, stored)
    ) {
      // A rotated token may still share the held account's app grant. Cancellation
      // must not revoke that grant and invalidate the credential we are keeping.
      if (!stored) void this.revoke(next);
      throw new GmailAuthCancelledError();
    }
    if (grantedScopes(next).size === 0) {
      if (!stored) void this.revoke(next);
      throw new GmailConsentDeclinedError('no_scopes_granted');
    }
    const verified = await this.verify(next, signal);
    this.requireCurrent(key, stored, generation, signal, canConnect);
    if (verified.address !== key) {
      // Revoking at Google ends the app's grant for that user: never do it to
      // an account Brief holds, whose own stored credential would die with it.
      if (!this.exists(verified.address)) void this.revoke(verified.tokens);
      this.deps.log('[google] consent returned a different account; kept the existing credential');
      throw new GoogleAccountMismatchError();
    }
    const lost = stored ? lostScopes(stored, verified.tokens) : [];
    if (lost.length) {
      // Do not revoke the returned credential here: it could share the old grant.
      this.deps.log(`[google] a new grant left out ${lost.sort().join(',')}; kept the existing credential`);
      throw new GoogleScopeLossError(lost);
    }
    // A grant that keeps every held service is saved even without `scope`:
    // the caller turns on what was granted and reports what was not.
    this.save(key, verified.tokens, true);
    const granted = grantedScopes(verified.tokens);
    this.deps.log(
      `[google] credential ${stored ? 'updated' : 'saved'} for an account; granted ${[...granted].sort().join(',')}`,
    );
    return { account: key, tokens: verified.tokens, granted, fresh: stored === null, asked: true };
  }

  private async consentOnce(opts: {
    scopes: readonly string[];
    loginHint?: string;
    prompt?: GooglePrompt;
    signal: AbortSignal;
  }): Promise<GmailTokens> {
    this.consentPending = true;
    try {
      return await this.deps.consent(opts);
    } finally {
      this.consentPending = false;
    }
  }

  private isSameCredential(key: string, stored: GmailTokens | null): boolean {
    const current = this.load(key);
    return stored === null
      ? current === null
      : current !== null && credentialBasis(current) === credentialBasis(stored);
  }
  private requireCurrent(
    key: string,
    stored: GmailTokens | null,
    generation: number,
    signal: AbortSignal,
    canConnect: CanConnect,
  ): void {
    if (
      !canConnect(key) ||
      signal.aborted ||
      generation !== this.generation(key) ||
      !this.isSameCredential(key, stored)
    )
      throw new GmailAuthCancelledError();
  }

  /**
   * The refresh fence. A worker's refreshed token pair is stored only as its
   * own account's credential, only while the reporting source account is
   * still enabled at the operation's generation (`current`), and only if that
   * account's stored credential is the one the refresh began from (`basis`).
   * An operation that outlives a Disconnect or an add-scope replacement
   * therefore cannot recreate or overwrite a credential, and can never write
   * another account's.
   */
  acceptRefresh(input: { key: string; current: boolean; basis: string; tokens: GmailTokens }): boolean {
    if (!input.current) return false;
    const stored = this.load(input.key);
    if (!stored || credentialBasis(stored) !== input.basis) return false;
    try {
      this.save(input.key, input.tokens);
      return true;
    } catch {
      this.deps.log('[google] refreshed credential dropped: could not store it');
      return false;
    }
  }
}
