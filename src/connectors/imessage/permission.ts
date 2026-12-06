/**
 * iMessage / Full Disk Access permission state.
 *
 * iMessage shares the macOS TCC `Full Disk Access` category with Apple
 * Notes and Apple Mail. The `Preferences.permissions.full_disk_access`
 * key is the single source of truth — granting FDA for Notes also
 * grants it for iMessage, so a user who already onboarded Notes (Inc 6)
 * skips the FdaRequestModal entirely when connecting iMessage.
 *
 * The probe distinguishes three states:
 *
 *   granted              — chat.db is readable (FDA satisfied)
 *   permission-denied    — chat.db exists but EPERM/EACCES on open
 *   messages-not-set-up  — chat.db simply does not exist on this Mac
 *
 * The third state is iMessage-specific. Apple Notes is harder to be
 * "not set up" (Notes.app exists on every Mac); iMessage truly can be
 * dormant on a clean install. Surface the distinct state so the
 * Settings pill copy reads "iMessage not set up on this Mac" instead
 * of the misleading "permission denied."
 */

import { existsSync } from 'node:fs';

export type ImessagePermissionState = 'granted' | 'permission-denied' | 'messages-not-set-up';

export interface ImessagePermissionDeps {
  /** Path to chat.db; injected so tests can point at fixtures. */
  chatDbPath: string;
  /**
   * Hook tests use to override the actual filesystem probe. Default
   * implementation is `existsSync(path)`.
   */
  probeExists?: (path: string) => boolean;
  /**
   * Hook tests use to override the open-attempt that distinguishes EPERM
   * from "chat.db missing." Default implementation opens the file in
   * read-only mode and immediately closes it.
   */
  probeOpenable?: (path: string) => boolean;
}

export function probeImessageAccess(deps: ImessagePermissionDeps): ImessagePermissionState {
  const exists = deps.probeExists ?? existsSync;
  const openable = deps.probeOpenable ?? defaultOpenProbe;
  if (!exists(deps.chatDbPath)) {
    // The dance between "FDA denied" and "file truly absent" matters
    // for UX. Without FDA, statting the protected path doesn't raise
    // EPERM through existsSync — it swallows the error and returns false.
    // So a false here is ambiguous: either iMessage isn't set up OR
    // FDA is denied. We assume "not set up" by default; if FDA is
    // granted but the file is still missing, the user really doesn't
    // have iMessage. The Settings UI surfaces both copies plus a link
    // to the FDA System Settings pane regardless, so the user has a
    // recovery path either way.
    return 'messages-not-set-up';
  }
  // File exists. Try to open — distinguishes "FDA granted" from
  // "FDA missing but file path resolved via symlink".
  return openable(deps.chatDbPath) ? 'granted' : 'permission-denied';
}

function defaultOpenProbe(path: string): boolean {
  try {
    // Best-effort open. Inc 9 doesn't actually need to read here — the
    // imsg subprocess does the real open later. The point is to detect
    // EPERM cheaply before spawning imsg.
    const fs = require('node:fs') as typeof import('node:fs');
    const fd = fs.openSync(path, 'r');
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

/**
 * Default chat.db path on macOS. Off-darwin returns the same path; the
 * file simply won't exist and the probe returns `messages-not-set-up`.
 */
export function defaultChatDbPath(home: string): string {
  return `${home}/Library/Messages/chat.db`;
}
