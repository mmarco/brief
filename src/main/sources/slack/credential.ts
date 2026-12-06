/**
 * A Slack workspace's session credential (add-slack-source, D116): the user's
 * xoxc token and d cookie, held ONLY through safeStorage, one file per account
 * at `connector-state/slack-accounts/<sha256(account key)>.bin`. The file names
 * its account so a stray file cannot stand in for another workspace. Nothing
 * else keeps a copy: the sign-in window's session is in memory and discarded.
 * New code uses the async safeStorage API (the sync one goes away in Electron 46).
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

/**
 * Where the session came from (D116): Brief's own sign-in window, or pasted by
 * the user from their browser. Only a `window` session is Brief's to sign out
 * at Disconnect (D121); a `pasted` one is the user's browser session.
 */
export type SlackSessionOrigin = 'window' | 'pasted';

export interface SlackCredential {
  accountKey: string;
  teamId: string;
  userId: string;
  token: string;
  cookie: string;
  /** Saved inside the encrypted payload; a payload written before it existed reads as `window`. */
  origin?: SlackSessionOrigin;
}

/** safeStorage in the app; an identity cipher only in dev fixtures and e2e (no Keychain). */
export interface SlackCipher {
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

export class SlackEncryptionUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('slack-encryption-unavailable', options);
    this.name = 'SlackEncryptionUnavailableError';
  }
}

/**
 * A credential file exists but cannot be opened: no secure storage, or it
 * refuses to decrypt the file (the Keychain locked or denying, a bundle whose
 * signature changed). Not a missing session (that is Sign in again) and never
 * a silent "nothing to read": the check fails with this code and is retried.
 */
export class SlackSessionUnreadableError extends Error {
  readonly code = 'slack-session-unreadable';
  constructor(options?: { cause?: unknown }) {
    super('slack-session-unreadable', options);
    this.name = 'SlackSessionUnreadableError';
  }
}

/**
 * Seal a credential: no cipher, or one that cannot encrypt (safeStorage unavailable, the Keychain refusing), is
 * secure storage being unavailable, never a refused session, so the sign-in says so (`encryption-unavailable`).
 */
async function seal(cipher: SlackCipher | null, credential: SlackCredential): Promise<Buffer> {
  if (!cipher) throw new SlackEncryptionUnavailableError();
  try {
    return await cipher.encrypt(JSON.stringify({ version: 1, ...credential }));
  } catch (cause) {
    throw new SlackEncryptionUnavailableError({ cause });
  }
}

const dirOf = (stateDir: string): string => join(stateDir, 'slack-accounts');
export function slackCredentialPath(stateDir: string, accountKey: string): string {
  return join(dirOf(stateDir), `${createHash('sha256').update(accountKey).digest('hex')}.bin`);
}

export function hasSlackCredential(stateDir: string, accountKey: string): boolean {
  return existsSync(slackCredentialPath(stateDir, accountKey));
}

/** Store the credential: written beside, then renamed, owner-only. */
export async function saveSlackCredential(
  stateDir: string,
  cipher: SlackCipher | null,
  credential: SlackCredential,
): Promise<void> {
  const sealed = await seal(cipher, credential);
  const path = slackCredentialPath(stateDir, credential.accountKey);
  mkdirSync(dirOf(stateDir), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  await writeFile(temp, sealed, { mode: 0o600 });
  await rename(temp, path);
}

/** A credential encrypted and written beside its file, not yet in place. */
export interface PreparedSlackCredential {
  /**
   * Put it in place, synchronously, and return a synchronous undo that puts
   * back what the file held before (or removes it). Sign-in checks that no
   * Disconnect intervened, commits and enables the account in one turn of the
   * event loop, so nothing can begin between the check and an undo.
   */
  commit(): () => void;
  /** Drop it unused; the file in place is untouched. */
  discard(): void;
}

/**
 * Encrypt and write the credential beside its file (the slow, asynchronous
 * part). Nothing is replaced until commit; a failed write changes nothing.
 */
export async function prepareSlackCredential(
  stateDir: string,
  cipher: SlackCipher | null,
  credential: SlackCredential,
): Promise<PreparedSlackCredential> {
  const sealed = await seal(cipher, credential);
  const path = slackCredentialPath(stateDir, credential.accountKey);
  mkdirSync(dirOf(stateDir), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, sealed, { mode: 0o600 });
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
  let settled = false;
  return {
    commit() {
      if (settled) throw new Error('slack-credential-settled');
      settled = true;
      const previous = existsSync(path) ? readFileSync(path) : null;
      renameSync(temp, path);
      return () => {
        if (!previous) {
          rmSync(path, { force: true });
          return;
        }
        const back = `${path}.${randomUUID()}.tmp`;
        writeFileSync(back, previous, { mode: 0o600 });
        renameSync(back, path);
      };
    },
    discard() {
      if (settled) return;
      settled = true;
      rmSync(temp, { force: true });
    },
  };
}

/**
 * Boot: remove every credential file (and any half-written one) whose account
 * Brief no longer holds — a sign-in that exited after its file was in place
 * but before the account was enabled. Only the files of `keep` stay. The
 * session is not signed out first: that would hold boot on the network for a
 * session Brief never used. Returns how many files were removed.
 *
 * A sign-in may run meanwhile, so `keep` is asked again right before each
 * file goes, and the check and the removal happen in one turn (`rmSync`): a
 * credential a sign-in commits (and enables in that same turn) is never
 * removed. While `signingIn()` holds, half-written files stay too: one may be
 * that sign-in's, to be put in place; the next boot sweeps what it leaves.
 */
export async function sweepSlackCredentials(
  stateDir: string,
  keep: Iterable<string> | (() => Iterable<string>),
  o: { signingIn?: () => boolean } = {},
): Promise<number> {
  const kept = (): Set<string> =>
    new Set(
      [...(typeof keep === 'function' ? keep() : keep)].map((key) => basename(slackCredentialPath(stateDir, key))),
    );
  let entries: string[];
  try {
    entries = await readdir(dirOf(stateDir));
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of entries) {
    if (kept().has(name)) continue;
    if (name.endsWith('.tmp') && o.signingIn?.()) continue;
    rmSync(join(dirOf(stateDir), name), { force: true });
    removed++;
    // One file per turn: a sign-in waiting on the event loop is not held up by a long list.
    await new Promise<void>((r) => setImmediate(r));
  }
  return removed;
}

/**
 * The account's credential, or null when there is no file or what it holds is
 * no credential of this account. A file that cannot be decrypted (no secure
 * storage, or it refuses) throws SlackSessionUnreadableError.
 */
export async function loadSlackCredential(
  stateDir: string,
  cipher: SlackCipher | null,
  accountKey: string,
): Promise<(SlackCredential & { origin: SlackSessionOrigin }) | null> {
  const path = slackCredentialPath(stateDir, accountKey);
  if (!existsSync(path)) return null;
  if (!cipher) throw new SlackSessionUnreadableError();
  let text: string;
  try {
    text = await cipher.decrypt(await readFile(path));
  } catch (cause) {
    throw new SlackSessionUnreadableError({ cause });
  }
  try {
    const value = JSON.parse(text) as Partial<Omit<SlackCredential, 'origin'>> & { version?: number; origin?: unknown };
    if (
      value.version !== 1 ||
      value.accountKey !== accountKey ||
      typeof value.token !== 'string' ||
      typeof value.cookie !== 'string' ||
      typeof value.teamId !== 'string' ||
      typeof value.userId !== 'string'
    )
      return null;
    const origin: SlackSessionOrigin = value.origin === 'pasted' ? 'pasted' : 'window';
    return { accountKey, teamId: value.teamId, userId: value.userId, token: value.token, cookie: value.cookie, origin };
  } catch {
    return null;
  }
}

export async function deleteSlackCredential(stateDir: string, accountKey: string): Promise<void> {
  await rm(slackCredentialPath(stateDir, accountKey), { force: true });
}

/** The identity cipher for fixtures and e2e: never the Keychain. */
export const identitySlackCipher: SlackCipher = {
  encrypt: async (text) => Buffer.from(text, 'utf8'),
  decrypt: async (data) => data.toString('utf8'),
};
