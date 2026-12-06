/**
 * One encrypted MSAL token cache per Microsoft account (D136), mirroring Gmail's per-account token files
 * (`saveAccountTokens`, src/connectors/gmail/auth.ts) with an async cipher (safeStorage's async API, as Slack's
 * credential uses). Never plain text: the identity cipher exists only in fixture mode.
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface MicrosoftCipher {
  encrypt(text: string): Promise<Buffer>;
  decrypt(data: Buffer): Promise<string>;
}

const DIR = 'microsoft-accounts';

const path = (stateDir: string, key: string): string =>
  join(stateDir, DIR, `${createHash('sha256').update(key).digest('hex')}.bin`);

/** File existence only: checking never decrypts, so it never meets a Keychain prompt. */
export function microsoftCacheExists(stateDir: string, key: string): boolean {
  return existsSync(path(stateDir, key));
}

/**
 * The account's cache, or null when there is none, it cannot be decrypted (a re-signed bundle), its shape is
 * off, or it names another account. Never throws, so an unreadable file asks to Connect again like a missing one.
 */
export async function loadMicrosoftCache(
  stateDir: string,
  cipher: MicrosoftCipher,
  key: string,
): Promise<string | null> {
  let data: Buffer;
  try {
    data = await readFile(path(stateDir, key));
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(await cipher.decrypt(data)) as { version?: unknown; account?: unknown; cache?: unknown };
    return parsed.version === 1 && parsed.account === key && typeof parsed.cache === 'string' ? parsed.cache : null;
  } catch {
    console.warn('[microsoft-auth] token cache unreadable; treating as missing');
    return null;
  }
}

/**
 * tmp + rename, so a crash mid-write never leaves a half-written file; each write has its own temp name, and a
 * write or rename that fails removes its temp file before the failure is reported.
 */
export async function saveMicrosoftCache(
  stateDir: string,
  cipher: MicrosoftCipher,
  key: string,
  cache: string,
): Promise<void> {
  mkdirSync(join(stateDir, DIR), { recursive: true, mode: 0o700 });
  const target = path(stateDir, key);
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  const data = await cipher.encrypt(JSON.stringify({ version: 1, account: key, cache }));
  try {
    await writeFile(temp, data, { mode: 0o600 });
    await rename(temp, target);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export function deleteMicrosoftCache(stateDir: string, key: string): void {
  rmSync(path(stateDir, key), { force: true });
}
