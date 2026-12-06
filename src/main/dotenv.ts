/**
 * resolveDotenvFile — which `.env` main loads at boot.
 *
 * The checkout's own `.env` always wins. When there is none AND the checkout
 * is a linked git worktree, the main checkout's `.env` is used instead.
 * `.env` is gitignored, so `git worktree add` never copies it, and every new
 * worktree used to boot with no Gmail OAuth client and no ANTHROPIC_API_KEY
 * ("Gmail not configured").
 *
 * A fallback, never a merge. process.loadEnvFile only fills missing keys, so
 * layering both files would let the main checkout's ANTHROPIC_API_KEY into a
 * worktree whose `.env` leaves it out on purpose to stay on Tier 0.
 *
 * Pure fs, no `git` spawn: a linked worktree's `.git` is a FILE holding
 * `gitdir: <common>/worktrees/<name>`, that directory's `commondir` names the
 * shared `.git`, and the shared `.git`'s parent is the main checkout.
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

export interface DotenvFile {
  path: string;
  /** `checkout`: this checkout's own file. `main-checkout`: the worktree fallback. */
  from: 'checkout' | 'main-checkout';
}

export function resolveDotenvFile(checkoutRoot: string): DotenvFile | null {
  const own = join(checkoutRoot, '.env');
  if (existsSync(own)) return { path: own, from: 'checkout' };

  const main = mainCheckoutOf(checkoutRoot);
  if (!main) return null;
  const fallback = join(main, '.env');
  return existsSync(fallback) ? { path: fallback, from: 'main-checkout' } : null;
}

/** The main checkout's root when `checkoutRoot` is a linked worktree, else null. */
export function mainCheckoutOf(checkoutRoot: string): string | null {
  try {
    const dotGit = join(checkoutRoot, '.git');
    // A `.git` directory means this IS the main checkout.
    if (!statSync(dotGit).isFile()) return null;

    const gitdirLine = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, 'utf8'));
    if (!gitdirLine?.[1]) return null;
    // `git worktree add --relative-paths` writes a relative gitdir.
    const gitdir = resolve(checkoutRoot, gitdirLine[1]);

    // Only linked worktrees have `commondir`; a submodule's gitdir does not,
    // and this read throws for it.
    const common = resolve(gitdir, readFileSync(join(gitdir, 'commondir'), 'utf8').trim());
    // A bare repository has no working tree to hold a `.env`.
    if (basename(common) !== '.git') return null;

    const main = dirname(common);
    return main === resolve(checkoutRoot) ? null : main;
  } catch {
    return null;
  }
}
