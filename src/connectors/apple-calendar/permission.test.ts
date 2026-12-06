import { describe, expect, it, vi } from 'vitest';
import { readCalendarAuth, requestCalendarAccess } from './permission.js';
import type { MacPermissionsLib } from '../_macPermissions.js';
import type { AuthStatus } from './native/index.js';

const SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars';

/** The binding answers each status in turn, then keeps answering the last one. */
function native(...statuses: AuthStatus[]): { getAuthStatus: () => AuthStatus } {
  let i = 0;
  return { getAuthStatus: () => statuses[Math.min(i++, statuses.length - 1)]! };
}

function lib(outcome: 'authorized' | 'denied' = 'authorized'): MacPermissionsLib {
  return {
    // node-mac-permissions reports write-only as "not determined", so its
    // status must never be consulted.
    getAuthStatus: () => {
      throw new Error('Calendar status must come from the binding');
    },
    askForContactsAccess: async () => 'authorized',
    askForCalendarAccess: vi.fn(async () => outcome),
  };
}

describe('readCalendarAuth', () => {
  it.each<[AuthStatus, string]>([
    ['fullAccess', 'granted'],
    ['notDetermined', 'unprompted'],
    ['writeOnly', 'denied'],
    ['denied', 'denied'],
    ['restricted', 'denied'],
  ])('%s reads as %s', (status, state) => {
    expect(readCalendarAuth({ native: native(status) })).toBe(state);
  });
});

describe('requestCalendarAccess', () => {
  it('full access: no prompt, persists granted', async () => {
    const l = lib();
    const writePerms = vi.fn();
    expect(await requestCalendarAccess({ native: native('fullAccess'), writePerms, permissions: l })).toEqual({
      state: 'granted',
      status: 'fullAccess',
    });
    expect(l.askForCalendarAccess).not.toHaveBeenCalled();
    expect(writePerms).toHaveBeenCalledWith('granted');
  });

  it.each<AuthStatus>(['writeOnly', 'denied', 'restricted'])(
    '%s: no prompt (macOS will not ask again), opens System Settings, persists denied',
    async (status) => {
      const l = lib();
      const writePerms = vi.fn();
      const openExternal = vi.fn();
      expect(await requestCalendarAccess({ native: native(status), writePerms, openExternal, permissions: l })).toEqual(
        { state: 'denied', status },
      );
      expect(l.askForCalendarAccess).not.toHaveBeenCalled();
      expect(openExternal).toHaveBeenCalledWith(SETTINGS);
      expect(writePerms).toHaveBeenCalledWith('denied');
    },
  );

  it('not determined: asks for full access, then reads the binding again', async () => {
    const l = lib('authorized');
    const writePerms = vi.fn();
    expect(
      await requestCalendarAccess({ native: native('notDetermined', 'fullAccess'), writePerms, permissions: l }),
    ).toEqual({ state: 'granted', status: 'fullAccess' });
    expect(l.askForCalendarAccess).toHaveBeenCalledWith('full');
    expect(writePerms).toHaveBeenCalledWith('granted');
  });

  it('not determined, then "Add Events Only": the prompt reports success, the binding says write-only', async () => {
    const l = lib('authorized');
    const writePerms = vi.fn();
    const openExternal = vi.fn();
    expect(
      await requestCalendarAccess({
        native: native('notDetermined', 'writeOnly'),
        writePerms,
        openExternal,
        permissions: l,
      }),
    ).toEqual({ state: 'denied', status: 'writeOnly' });
    expect(openExternal).toHaveBeenCalledWith(SETTINGS);
    expect(writePerms).toHaveBeenCalledWith('denied');
  });

  it('not determined, then rejected: persists denied and opens System Settings', async () => {
    const writePerms = vi.fn();
    const openExternal = vi.fn();
    expect(
      await requestCalendarAccess({
        native: native('notDetermined', 'denied'),
        writePerms,
        openExternal,
        permissions: lib('denied'),
      }),
    ).toEqual({ state: 'denied', status: 'denied' });
    expect(openExternal).toHaveBeenCalledOnce();
    expect(writePerms).toHaveBeenCalledWith('denied');
  });

  it('not determined, prompt closed without a choice: stays unprompted and opens nothing', async () => {
    const writePerms = vi.fn();
    const openExternal = vi.fn();
    expect(
      await requestCalendarAccess({
        native: native('notDetermined', 'notDetermined'),
        writePerms,
        openExternal,
        permissions: lib('denied'),
      }),
    ).toEqual({ state: 'unprompted', status: 'notDetermined' });
    expect(openExternal).not.toHaveBeenCalled();
    expect(writePerms).toHaveBeenCalledWith('unprompted');
  });
});
