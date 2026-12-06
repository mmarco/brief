/**
 * Apple Contacts / TCC permission state.
 *
 *   1. readContactsAuth()  — synchronous, no prompt.
 *   2. If `unprompted`, the renderer shows the explainer modal,
 *      then calls `requestContactsAccess()` which fires the OS prompt.
 *   3. If already `denied`, we open System Settings → Privacy &
 *      Security → Contacts (Apple won't re-prompt after a denial).
 *
 * D4 refactor (Inc 8): now routes through node-mac-permissions instead
 * of the native Contacts binding's `requestAccess()` shim. The native
 * binding STILL exposes `getAuthStatus`/`requestAccess` because the
 * AppleContactsConnector's `initialize()` uses them as a defensive
 * fallback path. Both routes ultimately query the same CNContactStore,
 * so they can't disagree.
 *
 * Public function signatures unchanged — `src/main/index.ts` callers
 * only adjust the deps shape (drop `native:`, no other changes).
 */

import type { PermissionState } from '../../shared/web/types.js';
import { loadPermissions, mapPermissionStatus, type MacPermissionsLib } from '../_macPermissions.js';

export interface ContactsPermissionDeps {
  /** Persist updated state. */
  writePerms(state: PermissionState): void;
  /** Open a URL externally (System Settings deep-link). Inject for tests. */
  openExternal?: (url: string) => void;
  /** Test override. Production calls leave undefined and the lib is lazy-loaded. */
  permissions?: MacPermissionsLib;
}

export class ContactsPermissionDeniedError extends Error {
  constructor() {
    super('Contacts access was denied by the user');
    this.name = 'ContactsPermissionDeniedError';
  }
}

const SETTINGS_DEEP_LINK = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts';

export function readContactsAuth(deps: ContactsPermissionDeps): PermissionState {
  const lib = deps.permissions ?? loadPermissions();
  return mapPermissionStatus(lib.getAuthStatus('contacts'));
}

export async function requestContactsAccess(deps: ContactsPermissionDeps): Promise<PermissionState> {
  const lib = deps.permissions ?? loadPermissions();
  const rawBefore = lib.getAuthStatus('contacts');
  const before = mapPermissionStatus(rawBefore);
  // Log every connect attempt with both raw + mapped state so we can
  // diagnose "I granted in System Settings but the app still says
  // permission-denied" without re-instrumenting next time.
  console.log(`[contacts] requestContactsAccess: rawStatus=${rawBefore} mapped=${before}`);

  if (before === 'granted') {
    deps.writePerms('granted');
    return 'granted';
  }

  if (before === 'denied') {
    console.log('[contacts] denied → opening System Settings as recovery affordance');
    if (deps.openExternal) deps.openExternal(SETTINGS_DEEP_LINK);
    deps.writePerms('denied');
    return 'denied';
  }

  // unprompted → fire the OS prompt.
  console.log('[contacts] unprompted → firing OS prompt');
  const outcome = await lib.askForContactsAccess();
  const state = mapPermissionStatus(outcome);
  console.log(`[contacts] prompt outcome: raw=${outcome} mapped=${state}`);
  if (state === 'denied' && deps.openExternal) {
    deps.openExternal(SETTINGS_DEEP_LINK);
  }
  deps.writePerms(state);
  return state;
}
