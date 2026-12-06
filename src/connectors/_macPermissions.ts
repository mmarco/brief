/**
 * Thin adapter over node-mac-permissions (D4, Inc 8).
 *
 * Centralizes:
 *   - The shape of the lib (string-typed status with a space in
 *     `'not determined'`) → our four-state PermissionState.
 *   - Lazy-load + darwin guard so non-darwin tests don't try to require
 *     the native module.
 *   - A test seam: callers pass `lib` to override the imported module
 *     in unit tests; production passes nothing and we lazy-require.
 *
 * Why a shared helper instead of duplicating in each connector's
 * permission.ts: Inc 8 already adds a second TCC category (calendars).
 * Inc 11 (Mail) and any future Apple connector need the same shape.
 * Calendar uses only `askForCalendarAccess` here: its status comes from the
 * EventKit binding, because this lib reports write-only access as
 * 'not determined'.
 * Two callsites is the threshold for extraction.
 */

import { createRequire } from 'node:module';
import type { PermissionState } from '../shared/web/types.js';

/** Subset of node-mac-permissions we actually use. Keeps the test stub minimal. */
export interface MacPermissionsLib {
  getAuthStatus(type: 'contacts' | 'calendar' | 'full-disk-access' | 'reminders'): string;
  askForContactsAccess(): Promise<'authorized' | 'denied'>;
  askForCalendarAccess(level?: 'write-only' | 'full'): Promise<'authorized' | 'denied'>;
}

let cached: MacPermissionsLib | null = null;

export function loadPermissions(): MacPermissionsLib {
  if (cached) return cached;
  if (process.platform !== 'darwin') {
    throw new Error('node-mac-permissions is darwin-only');
  }
  // `node-mac-permissions` is CJS; this file is part of the ESM main
  // bundle (project-wide `type: module`). A bare `require` here works
  // in vitest (it shims a Node-style require globally) but throws
  // `ReferenceError: require is not defined` in the packaged Electron
  // main. Use createRequire so it works in both. Same pattern as
  // src/connectors/apple-contacts/native/index.ts loadNative().
  const requireFn = createRequire(import.meta.url);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = requireFn('node-mac-permissions') as MacPermissionsLib;
  cached = mod;
  return mod;
}

/** Reset the cached lib reference. Test-only. */
export function _resetForTest(next?: MacPermissionsLib): void {
  cached = next ?? null;
}

/**
 * Map node-mac-permissions' string-typed status into the canonical
 * four-state PermissionState. The lib uses `'not determined'` (with a
 * space) which we treat as `unprompted`; `'limited'` is iOS-only and
 * shouldn't appear for the categories we ask about, but we map it to
 * `granted` defensively.
 */
export function mapPermissionStatus(s: string): PermissionState {
  switch (s) {
    case 'authorized':
    case 'limited':
      return 'granted';
    case 'denied':
    case 'restricted':
      return 'denied';
    case 'not determined':
      return 'unprompted';
    default:
      return 'unprompted';
  }
}
