/** Microsoft sign-in, consent and access tokens (D133–D136, D141). No Electron import; main wires the deps. */
import { microsoftAccountKey, microsoftAccountType } from '../../source/accountKeys.js';
import type { MicrosoftAccount } from '../../db/microsoft/microsoftAccounts.js';
import type { MicrosoftSource } from '../../shared/web/microsoft.js';
import type { GraphMe } from '../../connectors/outlook-mail/graph-client.js';
import { MicrosoftAuthError, type MicrosoftAuthPort } from './authPort.js';
import {
  deleteMicrosoftCache,
  loadMicrosoftCache,
  microsoftCacheExists,
  saveMicrosoftCache,
  type MicrosoftCipher,
} from './credentialStore.js';
import {
  graphScope,
  MICROSOFT_SIGN_IN_SCOPES,
  scopesFor,
  mailWriteScopes,
  hasMailWriteScopes,
  starWriteScopes,
  hasStarWriteScopes,
} from './scopes.js';

/** The incremental write consents (D7 of complete-uat-ws03-chat-threads-stars adds star sync beside compose). */
type WriteGrant = 'mail-write' | 'star-write';
const WRITE_GRANTS: Record<WriteGrant, { scopes: () => string[]; holds: (scopes: readonly string[]) => boolean }> = {
  'mail-write': { scopes: mailWriteScopes, holds: hasMailWriteScopes },
  'star-write': { scopes: starWriteScopes, holds: hasStarWriteScopes },
};

export interface MicrosoftConnectionDeps {
  stateDir(): string;
  /** safeStorage (async) in the app, a plain cipher in fixtures; null when encryption is unavailable. */
  cipher(): MicrosoftCipher | null;
  auth(): MicrosoftAuthPort;
  me(accessToken: string, signal: AbortSignal): Promise<GraphMe>;
  log(line: string): void;
}

export interface MicrosoftSignIn {
  account: MicrosoftAccount;
  addresses: string[];
  granted: string[];
  fresh: boolean;
}

export class MicrosoftAccountMismatchError extends Error {
  constructor() {
    super('Microsoft signed in to a different account than the one being reconnected. Nothing was changed.');
    this.name = 'MicrosoftAccountMismatchError';
  }
}

export class MicrosoftSignInInProgressError extends Error {
  readonly code = 'microsoft-sign-in-in-progress';
  constructor() {
    super('A Microsoft sign-in is already in progress. Finish or cancel it first.');
    this.name = 'MicrosoftSignInInProgressError';
  }
}

export class MicrosoftEncryptionUnavailableError extends Error {
  constructor() {
    super('Secure storage is unavailable, so Brief cannot keep a Microsoft sign-in.');
    this.name = 'MicrosoftEncryptionUnavailableError';
  }
}

export class MicrosoftSignInCancelledError extends Error {
  constructor() {
    super('Microsoft sign-in was cancelled.');
    this.name = 'MicrosoftSignInCancelledError';
  }
}

const lower = (s: string): string => s.trim().toLowerCase();

/**
 * Commits the verified account's row (`upsertMicrosoftAccount`). It runs before the token cache is saved (D136):
 * when it throws, nothing is saved, so a new account keeps no credential and a held one keeps its previous cache.
 * Required, so no Microsoft source can save a credential without its account row.
 */
export type CommitMicrosoftAccount = (signIn: MicrosoftSignIn) => void;

/** The account's own addresses: mail, UPN and its SMTP proxy addresses, deduplicated and sorted. */
function ownAddresses(me: GraphMe): string[] {
  const proxies = me.proxyAddresses.filter((p) => /^smtp:/i.test(p)).map((p) => p.slice(5));
  return [
    ...new Set(
      [me.mail, me.userPrincipalName, ...proxies].filter((a): a is string => !!a && a.includes('@')).map(lower),
    ),
  ].sort();
}

export class MicrosoftConnection {
  private busy = false;
  /** Bumped by `forget`: a sign-in or refresh that started before it never writes afterwards. */
  private readonly generations = new Map<string, number>();
  /** One write chain per account, so overlapping saves land in call order. */
  private readonly writes = new Map<string, Promise<void>>();

  constructor(private readonly deps: MicrosoftConnectionDeps) {}

  exists(key: string): boolean {
    return microsoftCacheExists(this.deps.stateDir(), key);
  }

  signInPending(): boolean {
    return this.busy;
  }

  forget(key: string): void {
    this.generations.set(key, this.generation(key) + 1);
    deleteMicrosoftCache(this.deps.stateDir(), key);
  }

  /** Step 1 of an add (design D134): sign-in basics only, so a tenant that blocks mail still yields the account. */
  addAccount(
    signal: AbortSignal,
    canConnect: (key: string | null) => boolean,
    commit: CommitMicrosoftAccount,
  ): Promise<MicrosoftSignIn> {
    return this.serial(() => this.consent(null, null, signal, canConnect, commit));
  }

  /** Step 2: one source's scope for an account Brief already holds; a sign-in to another account is refused. */
  ensureScope(
    account: MicrosoftAccount,
    source: MicrosoftSource,
    signal: AbortSignal,
    canConnect: (key: string | null) => boolean,
    commit: CommitMicrosoftAccount,
  ): Promise<MicrosoftSignIn> {
    return this.serial(() => this.consent(account, source, signal, canConnect, commit));
  }

  /** Explicit incremental write consent, bound to the same verified account/cache owner. */
  ensureMailWrite(
    account: MicrosoftAccount,
    signal: AbortSignal,
    canConnect: (key: string | null) => boolean,
    commit: CommitMicrosoftAccount,
  ): Promise<MicrosoftSignIn> {
    return this.serial(() => this.consent(account, 'mail-write', signal, canConnect, commit));
  }

  /**
   * Allow star sync (complete-uat-ws03-chat-threads-stars D7): Mail.ReadWrite alone, incrementally, for the same
   * verified account; a grant without it is `access_denied`.
   */
  ensureStarWrite(
    account: MicrosoftAccount,
    signal: AbortSignal,
    canConnect: (key: string | null) => boolean,
    commit: CommitMicrosoftAccount,
  ): Promise<MicrosoftSignIn> {
    return this.serial(() => this.consent(account, 'star-write', signal, canConnect, commit));
  }

  /**
   * A short-lived token for one dispatch (D141). The refresh token never leaves main. `forceRefresh` redeems the
   * refresh token even though the cached access token has time left: Graph rejected that token (R1-I1).
   */
  async accessToken(
    account: MicrosoftAccount,
    source: MicrosoftSource,
    options: { forceRefresh?: boolean } = {},
  ): Promise<{ accessToken: string; expiresAtMs: number }> {
    return this.tokenFor(account, scopesFor(source), options);
  }

  async mailWriteAccessToken(
    account: MicrosoftAccount,
    options: { forceRefresh?: boolean } = {},
  ): Promise<{ accessToken: string; expiresAtMs: number }> {
    return this.tokenFor(account, mailWriteScopes(), options, 'mail-write');
  }

  /** A star write's token (D7): it must hold Mail.ReadWrite, which a compose grant also holds. */
  async starWriteAccessToken(
    account: MicrosoftAccount,
    options: { forceRefresh?: boolean } = {},
  ): Promise<{ accessToken: string; expiresAtMs: number }> {
    return this.tokenFor(account, starWriteScopes(), options, 'star-write');
  }

  private async tokenFor(
    account: MicrosoftAccount,
    scopes: string[],
    options: { forceRefresh?: boolean },
    requireWrite: WriteGrant | null = null,
  ): Promise<{ accessToken: string; expiresAtMs: number }> {
    const cipher = this.cipher();
    const generation = this.generation(account.key);
    const cache = await loadMicrosoftCache(this.deps.stateDir(), cipher, account.key);
    if (!cache) throw new MicrosoftAuthError('no_tokens_found');
    const out = await this.deps.auth().silent({
      scopes,
      homeAccountId: account.homeAccountId,
      cache,
      ...(options.forceRefresh ? { forceRefresh: true } : {}),
    });
    if (this.generation(account.key) !== generation || !this.exists(account.key))
      throw new MicrosoftSignInCancelledError();
    if (requireWrite && !WRITE_GRANTS[requireWrite].holds(out.result.scopes))
      throw new MicrosoftAuthError('access_denied');
    if (out.cache !== cache) await this.save(cipher, account.key, out.cache, generation);
    if (this.generation(account.key) !== generation || !this.exists(account.key))
      throw new MicrosoftSignInCancelledError();
    return { accessToken: out.result.accessToken, expiresAtMs: out.result.expiresAtMs };
  }

  private generation(key: string): number {
    return this.generations.get(key) ?? 0;
  }

  private cipher(): MicrosoftCipher {
    const cipher = this.deps.cipher();
    if (!cipher) throw new MicrosoftEncryptionUnavailableError();
    return cipher;
  }

  /**
   * Queues one cache write behind the account's earlier ones. A write whose account was forgotten after its
   * generation was read is skipped, and one that a `forget` overtook mid-write is removed again.
   */
  private save(cipher: MicrosoftCipher, key: string, cache: string, generation: number): Promise<void> {
    const stateDir = this.deps.stateDir();
    const prior = this.writes.get(key) ?? Promise.resolve();
    const write = prior
      .catch(() => undefined)
      .then(async () => {
        if (this.generation(key) !== generation) return;
        await saveMicrosoftCache(stateDir, cipher, key, cache);
        if (this.generation(key) !== generation) deleteMicrosoftCache(stateDir, key);
      });
    this.writes.set(key, write);
    const done = (): void => {
      if (this.writes.get(key) === write) this.writes.delete(key);
    };
    void write.then(done, done);
    return write;
  }

  private async serial<T>(run: () => Promise<T>): Promise<T> {
    if (this.busy) throw new MicrosoftSignInInProgressError();
    this.busy = true;
    try {
      return await run();
    } finally {
      this.busy = false;
    }
  }

  private async consent(
    held: MicrosoftAccount | null,
    source: MicrosoftSource | WriteGrant | null,
    signal: AbortSignal,
    canConnect: (key: string | null) => boolean,
    commit: CommitMicrosoftAccount,
  ): Promise<MicrosoftSignIn> {
    const cipher = this.cipher();
    if (!canConnect(held?.key ?? null)) throw new MicrosoftSignInCancelledError();
    const heldGeneration = held ? this.generation(held.key) : 0;
    const stored = held ? await loadMicrosoftCache(this.deps.stateDir(), cipher, held.key) : null;
    const write = source === 'mail-write' || source === 'star-write' ? WRITE_GRANTS[source] : null;
    const scopes =
      source === 'mail-write' || source === 'star-write'
        ? WRITE_GRANTS[source].scopes()
        : source
          ? scopesFor(source)
          : MICROSOFT_SIGN_IN_SCOPES.map(graphScope);
    const out = await this.deps.auth().interactive({
      scopes,
      prompt: held ? 'consent' : 'select_account',
      cache: stored,
      signal,
      ...(held ? { loginHint: held.address } : {}),
    });
    if (signal.aborted) throw new MicrosoftSignInCancelledError();
    const me = await this.deps.me(out.result.accessToken, signal);
    const type = microsoftAccountType(out.result.tenantId);
    const address = lower(type === 'personal' ? (me.mail ?? me.userPrincipalName) : me.userPrincipalName);
    const addresses = ownAddresses(me);
    // The token and the profile must name the same person (preferred_username is one of the account's addresses).
    const username = lower(out.result.username);
    if (!addresses.includes(username) && username !== address) throw new MicrosoftAccountMismatchError();
    const key = microsoftAccountKey(out.result.tenantId, address);
    if (held && key !== held.key) throw new MicrosoftAccountMismatchError();
    if (write && !write.holds(out.result.scopes)) throw new MicrosoftAuthError('access_denied');
    if (signal.aborted || !canConnect(key) || (held && this.generation(key) !== heldGeneration))
      throw new MicrosoftSignInCancelledError();
    const fresh = !this.exists(key);
    const generation = held ? heldGeneration : this.generation(key);
    const domain = address.split('@')[1] ?? null;
    const signIn: MicrosoftSignIn = {
      account: {
        key,
        address,
        tenantId: lower(out.result.tenantId),
        type,
        tenantDomain: type === 'work' ? domain : null,
        homeAccountId: out.result.homeAccountId,
      },
      addresses,
      granted: out.result.scopes,
      fresh,
    };
    // The account row first, then its cache (D136): a row that does not commit leaves no orphan credential.
    commit(signIn);
    await this.save(cipher, key, out.cache, generation);
    return signIn;
  }
}
