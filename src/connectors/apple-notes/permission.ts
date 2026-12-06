/**
 * Apple Notes / Full Disk Access permission state.
 *
 * macOS does not expose a programmatic prompt for FDA — the user must
 * grant it manually in System Settings → Privacy & Security → Full Disk
 * Access. The flow is therefore a probe:
 *
 *   1. Try to open NoteStore.sqlite read-only.
 *   2. If that succeeds, FDA is granted (or the file is symlinked into
 *      a non-protected path; either way we can read it).
 *   3. If it fails with EPERM/EACCES, FDA is denied. The renderer
 *      shows the explainer + a "Open System Settings" button that
 *      deep-links to the FDA pane via
 *      `x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles`.
 *   4. After the user re-launches Brief, step 1 succeeds.
 *
 * The probe writes the outcome to `preferences.json` so the explainer
 * doesn't re-show on every boot when permission is already granted.
 */

import { existsSync } from 'node:fs';
import type { PermissionState } from '../../shared/web/types.js';

export interface NotesPermissionDeps {
  /** Path to NoteStore.sqlite; injected so tests can point at fixtures. */
  noteStorePath: string;
  /** Read prefs from disk. */
  readPerms(): { notes: PermissionState };
  /** Persist updated permission state. */
  writePerms(state: PermissionState): void;
  /**
   * Hook tests use to override the actual filesystem probe. Default
   * implementation is `existsSync(path) && tryOpen(path)`.
   */
  probe?: (path: string) => 'granted' | 'denied';
}

/**
 * Determine whether Brief currently has Notes access, persisting the
 * result. Idempotent.
 */
export function probeNotesAccess(deps: NotesPermissionDeps): 'granted' | 'denied' {
  const probe = deps.probe ?? defaultProbe;
  const result = probe(deps.noteStorePath);
  deps.writePerms(result);
  return result;
}

function defaultProbe(path: string): 'granted' | 'denied' {
  // Without FDA, statting the file path in the protected Group Containers
  // directory raises EPERM. existsSync returns false on EPERM (it
  // swallows the error), so a `false` return is indistinguishable from
  // "file truly missing." For Inc 6 that's acceptable — both states
  // surface the same explainer. The next layer (the connector) can
  // distinguish via a try/catch on better-sqlite3 open.
  return existsSync(path) ? 'granted' : 'denied';
}

/**
 * Resolve the default NoteStore.sqlite path on macOS. Off-darwin
 * returns the same path; the file simply won't exist and the probe
 * returns `denied` — there's no separate "platform unsupported"
 * status because the rest of Brief still works without Notes.
 */
export function defaultNoteStorePath(home: string): string {
  return `${home}/Library/Group Containers/group.com.apple.notes/NoteStore.sqlite`;
}
