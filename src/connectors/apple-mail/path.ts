/**
 * Resolve the Apple Mail Envelope Index path.
 *
 *   ~/Library/Mail/V<N>/MailData/Envelope Index
 *
 * `N` is the Mail-format major version (V10 on macOS 26.x; past releases
 * used V8, V9). We glob the version directories and pick the
 * lexicographically largest matching directory that contains a readable
 * `Envelope Index` file.
 *
 * Throws `MailNotConfiguredError` when no candidate exists — meaning the
 * user has never opened Mail.app on this machine. The Settings row
 * surfaces this as a connector error (distinct from FDA denial).
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

export class MailNotConfiguredError extends Error {
  constructor() {
    super('Apple Mail has not been set up on this Mac (no Library/Mail/V*/MailData/Envelope Index found)');
    this.name = 'MailNotConfiguredError';
  }
}

/**
 * Resolve the path to the most-recent `Envelope Index`.
 * Throws `MailNotConfiguredError` when no candidate exists.
 *
 * Selection: largest `V<N>` directory (numeric N) whose
 * `MailData/Envelope Index` file exists and is non-empty. We don't pick by
 * mtime because Mail.app may rewrite stale files during account-removal
 * cleanup; the largest version is always the live one.
 */
export function defaultMailIndexPath(home: string): string {
  const root = join(home, 'Library', 'Mail');
  if (!safeExists(root, true)) throw new MailNotConfiguredError();

  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    throw new MailNotConfiguredError();
  }

  const versions = entries
    .map((name) => {
      const match = /^V(\d+)$/.exec(name);
      return match && match[1] !== undefined ? { name, n: Number.parseInt(match[1], 10) } : null;
    })
    .filter((x): x is { name: string; n: number } => x !== null)
    .sort((a, b) => b.n - a.n);

  for (const { name } of versions) {
    const candidate = join(root, name, 'MailData', 'Envelope Index');
    if (safeExists(candidate)) return candidate;
  }
  throw new MailNotConfiguredError();
}

function safeExists(p: string, directory = false): boolean {
  try {
    if (!existsSync(p)) return false;
    const facts = statSync(p);
    return directory ? facts.isDirectory() : facts.isFile() && facts.size > 0;
  } catch {
    // EPERM (no FDA) returns false. The connector's later open() will
    // surface the real error with EACCES; callers of this function only
    // need a hint about existence, not permission state.
    return false;
  }
}
