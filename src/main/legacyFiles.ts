/**
 * Delete the files only retired code wrote (design.md Decision 8): the legacy
 * Markdown corpus, which can still hold readable message text, the retired
 * QMD index and models, the legacy connector cursors and the legacy-cleanup
 * manifest, and the parked memory store (park-hindsight-memory P3: the
 * PostgreSQL cluster, the Hindsight home and its stored extraction prompts).
 * The retired one-shot cleanup removed the same three directories;
 * listing them here finishes a cleanup that stopped after its database step. Runs at every boot after
 * the profile opens; idempotent, so a failed deletion is retried next launch.
 *
 * The list is fixed. Nothing else under userData is ever touched: not
 * `source-files/`, not the `memory-runtime/` download cache, not the `connector-state/` files current sources read
 * (`imessage-config.json`, `gmail-config.json`, …), not credentials,
 * preferences or `backups/`.
 */
import { lstatSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const LEGACY_DERIVED_PATHS = [
  'content-md',
  'contact-md',
  'qmd',
  join('connector-state', 'gmail-backfill.json'),
  join('connector-state', 'imessage-backfill.json'),
  // add-multiple-google-accounts: Cancel now disables the account instead.
  join('connector-state', 'gmail-paused'),
  'brief-legacy-cleanup.json',
  'memory',
] as const;

export interface LegacyFilesResult {
  removed: string[];
  failed: string[];
}

export function removeLegacyDerivedFiles(
  userData: string,
  remove: (path: string) => void = (path) => rmSync(path, { recursive: true, force: true }),
): LegacyFilesResult {
  const result: LegacyFilesResult = { removed: [], failed: [] };
  for (const relative of LEGACY_DERIVED_PATHS) {
    const path = join(userData, relative);
    // A cursor sits one directory down: never follow a symlinked
    // connector-state out of the profile.
    if (dirname(relative) !== '.') {
      try {
        if (lstatSync(join(userData, dirname(relative))).isSymbolicLink()) {
          result.failed.push(relative);
          continue;
        }
      } catch {
        continue;
      }
    }
    try {
      // lstat: a symlink is removed as a link, never followed.
      lstatSync(path);
    } catch {
      continue;
    }
    try {
      remove(path);
      result.removed.push(relative);
    } catch (error) {
      result.failed.push(relative);
      console.warn(
        `[boot] could not remove legacy ${relative}; will retry next launch:`,
        (error as NodeJS.ErrnoException).code ?? error,
      );
    }
  }
  return result;
}
