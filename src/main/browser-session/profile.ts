/**
 * The one Brief-owned browser profile (add-browser-session-sources D2, D11). Every connected account uses
 * `<userData>/browser-profile/`. Brief never opens another browser profile, so every path that reaches Chrome
 * or a deletion passes `assertBrowserProfilePath` first.
 */
import { lstatSync } from 'node:fs';
import { chmod, mkdir, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const PROFILE_DIR_NAME = 'browser-profile';

export function browserProfileDir(userData: string): string {
  return join(userData, PROFILE_DIR_NAME);
}

/** Throws for every path that is not the Brief-owned profile directory of `userData`. */
export function assertBrowserProfilePath(path: string, userData: string): void {
  const expected = resolve(browserProfileDir(userData));
  const actual = resolve(path);
  const same = process.platform === 'win32' ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
  if (!same) throw new Error(`Brief uses only its own browser profile, not ${actual}`);
  const entry = lstatSync(actual, { throwIfNoEntry: false });
  if (entry && !entry.isDirectory()) throw new Error('Brief requires its own browser profile directory');
}

/** Creates the profile directory if necessary and makes sure that only the user can open it (mode 0700). */
export async function ensureBrowserProfile(userData: string): Promise<string> {
  const dir = browserProfileDir(userData);
  assertBrowserProfilePath(dir, userData);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  return dir;
}

/**
 * Deletes the whole profile directory when no account of any provider remains (D11). Returns true only when
 * a directory was deleted.
 */
export async function deleteBrowserProfileIfUnused(userData: string, connectedAccounts: number): Promise<boolean> {
  if (connectedAccounts > 0) return false;
  const dir = browserProfileDir(userData);
  assertBrowserProfilePath(dir, userData);
  try {
    await stat(dir);
  } catch {
    return false;
  }
  await rm(dir, { recursive: true, force: true });
  return true;
}
