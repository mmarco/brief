/**
 * Apple Calendar permission state (docs/designs/calendar-data.md, decision 4A).
 *
 * Status comes from Brief's own EventKit binding, the only source that tells
 * full access from write-only (EKTypes.h: fullAccess 3, writeOnly 4).
 * node-mac-permissions reports write-only as "not determined", so it is used
 * only to show the prompt.
 *
 *   binding status      PermissionState   Connect does
 *   fullAccess          granted           backfill
 *   notDetermined       unprompted        prompt for full access, then re-read the binding
 *   writeOnly           denied            open System Settings ("Allow Full Access")
 *   denied, restricted  denied            open System Settings
 *
 * macOS 14+ needs NSCalendarsFullAccessUsageDescription in Info.plist for the
 * prompt to fire; scripts/build-dev-app.sh and electron-builder.yml set it.
 * A rebuilt dev bundle orphans the grant (docs/BUILD.md), which reads here as
 * notDetermined.
 */

import type { PermissionState } from '../../shared/web/types.js';
import { loadPermissions, type MacPermissionsLib } from '../_macPermissions.js';
import type { AuthStatus, NativeCalendar } from './native/index.js';

export interface CalendarPermissionDeps {
  /** The EventKit binding: the one status source. */
  native: Pick<NativeCalendar, 'getAuthStatus'>;
  /** Persist updated state. */
  writePerms(state: PermissionState): void;
  /** Open a URL externally (System Settings deep-link). Inject for tests. */
  openExternal?: (url: string) => void;
  /** The prompt. Production leaves undefined and the lib is lazy-loaded. */
  permissions?: MacPermissionsLib;
}

export interface CalendarAccessResult {
  state: PermissionState;
  /** What the binding reported last; main turns it into Settings copy. */
  status: AuthStatus;
}

const SETTINGS_DEEP_LINK = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars';

export function permissionStateFor(status: AuthStatus): PermissionState {
  switch (status) {
    case 'fullAccess':
      return 'granted';
    case 'notDetermined':
      return 'unprompted';
    case 'writeOnly':
    case 'denied':
    case 'restricted':
      return 'denied';
  }
}

export function readCalendarAuth(deps: Pick<CalendarPermissionDeps, 'native'>): PermissionState {
  return permissionStateFor(deps.native.getAuthStatus());
}

/**
 * Get full access if it can still be asked for. Persists the outcome and
 * returns it with the binding's final status. macOS never re-prompts after a
 * choice, so anything but notDetermined opens System Settings instead. After
 * the prompt the binding is read again: "Add Events Only" answers the prompt
 * with success but leaves write-only access.
 */
export async function requestCalendarAccess(deps: CalendarPermissionDeps): Promise<CalendarAccessResult> {
  let status = deps.native.getAuthStatus();
  console.log(`[calendar] requestCalendarAccess: status=${status}`);

  if (status === 'notDetermined') {
    const lib = deps.permissions ?? loadPermissions();
    const outcome = await lib.askForCalendarAccess('full');
    status = deps.native.getAuthStatus();
    console.log(`[calendar] prompt outcome: raw=${outcome} status=${status}`);
  }

  const state = permissionStateFor(status);
  if (state === 'denied' && deps.openExternal) deps.openExternal(SETTINGS_DEEP_LINK);
  deps.writePerms(state);
  return { state, status };
}
