/**
 * Apple Mail / Full Disk Access permission state.
 *
 * Mail's `Envelope Index` lives under `~/Library/Mail/` — same FDA TCC
 * bucket as Apple Notes (Inc 6) and iMessage (Inc 9). macOS does not
 * expose a programmatic FDA prompt; the user grants it manually in
 * System Settings → Privacy & Security → Full Disk Access. The flow is
 * therefore a probe + the centralized FdaRequestModal.
 *
 *   1. probeMailAccess() → 'granted' if Envelope Index opens
 *      read-only, 'permission-denied' on EPERM, or
 *      'mail-not-set-up' when the file does not exist (distinct from
 *      a denial — Mail.app has simply never run on this Mac).
 *   2. If `permission-denied`, the renderer surfaces FdaRequestModal,
 *      which deep-links to Privacy_AllFiles and prompts a relaunch.
 *
 * Routing through `_macPermissions.getAuthStatus('full-disk-access')`
 * gives us the OS's current view; we still also try to open the file so
 * the user-facing pill distinguishes "FDA missing" from "Mail not set up."
 */

import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { loadPermissions, mapPermissionStatus, type MacPermissionsLib } from '../_macPermissions.js';

export type MailAccess = 'granted' | 'permission-denied' | 'mail-not-set-up';

export interface MailPermissionDeps {
  /** Path to `Envelope Index`. */
  mailIndexPath: string;
  /** Test override; production calls leave undefined. */
  permissions?: MacPermissionsLib;
  /** Test override for the SQLite open probe. */
  open?: (path: string) => void;
}

/**
 * Inspect Mail access on the running system. Synchronous. Does not write
 * to prefs — the caller decides what to persist based on the outcome.
 */
export function probeMailAccess(deps: MailPermissionDeps): MailAccess {
  // First check whether the file exists at all. `existsSync` returns
  // false on EPERM too, so this isn't authoritative; we differentiate
  // below via the better-sqlite3 open call. But when the file truly
  // doesn't exist, we surface a distinct status so Settings can say
  // "Mail not set up" instead of mis-blaming the user.
  if (!existsSync(deps.mailIndexPath)) {
    // Cross-check via the TCC lib: if FDA is granted (or unprompted on
    // some macOS versions), the file is simply absent → mail-not-set-up.
    // If FDA is denied, existsSync(path) returns false for the same
    // reason a real missing-file does — so we can't distinguish without
    // attempting the open. Try anyway; the catch below handles EPERM.
  }
  const open = deps.open ?? defaultOpen;
  try {
    open(deps.mailIndexPath);
    return 'granted';
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (/EACCES|EPERM|operation not permitted|denied/i.test(msg)) {
      return 'permission-denied';
    }
    if (/ENOENT|unable to open database file|fileMustExist/i.test(msg)) {
      // Try the OS-level signal: if FDA says granted but the file is
      // missing, it's a real "Mail not configured" condition. If FDA
      // says denied/unprompted, we can't tell — bias to
      // permission-denied so the user gets the FDA modal rather than
      // an incorrect "not set up" message.
      try {
        const lib = deps.permissions ?? loadPermissions();
        const fda = mapPermissionStatus(lib.getAuthStatus('full-disk-access'));
        return fda === 'granted' ? 'mail-not-set-up' : 'permission-denied';
      } catch {
        return 'mail-not-set-up';
      }
    }
    return 'permission-denied';
  }
}

function defaultOpen(path: string): void {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  db.close();
}
