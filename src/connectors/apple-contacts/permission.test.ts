import { describe, expect, it, vi } from 'vitest';
import { readContactsAuth, requestContactsAccess } from './permission.js';
import type { MacPermissionsLib } from '../_macPermissions.js';

function fakeLib(opts: {
  status: 'authorized' | 'denied' | 'restricted' | 'not determined';
  afterRequest?: 'authorized' | 'denied';
}): MacPermissionsLib {
  let status = opts.status;
  return {
    getAuthStatus: () => status,
    askForContactsAccess: async () => {
      const next = opts.afterRequest ?? (status as 'authorized' | 'denied');
      status = next;
      return next;
    },
    askForCalendarAccess: async () => 'authorized' as const,
  };
}

describe('readContactsAuth', () => {
  it('maps authorized → granted', () => {
    expect(readContactsAuth({ writePerms: () => {}, permissions: fakeLib({ status: 'authorized' }) })).toBe('granted');
  });
  it('maps denied / restricted → denied', () => {
    expect(readContactsAuth({ writePerms: () => {}, permissions: fakeLib({ status: 'denied' }) })).toBe('denied');
    expect(readContactsAuth({ writePerms: () => {}, permissions: fakeLib({ status: 'restricted' }) })).toBe('denied');
  });
  it('maps not determined → unprompted', () => {
    expect(readContactsAuth({ writePerms: () => {}, permissions: fakeLib({ status: 'not determined' }) })).toBe(
      'unprompted',
    );
  });
});

describe('requestContactsAccess', () => {
  it('short-circuits to granted when already authorized (no OS prompt)', async () => {
    const lib = fakeLib({ status: 'authorized' });
    const spy = vi.spyOn(lib, 'askForContactsAccess');
    const writePerms = vi.fn();
    expect(await requestContactsAccess({ writePerms, permissions: lib })).toBe('granted');
    expect(spy).not.toHaveBeenCalled();
    expect(writePerms).toHaveBeenCalledWith('granted');
  });

  it('opens System Settings + persists denied when previously denied', async () => {
    const lib = fakeLib({ status: 'denied' });
    const spy = vi.spyOn(lib, 'askForContactsAccess');
    const openExternal = vi.fn();
    const writePerms = vi.fn();
    expect(await requestContactsAccess({ writePerms, openExternal, permissions: lib })).toBe('denied');
    expect(spy).not.toHaveBeenCalled();
    expect(openExternal).toHaveBeenCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts',
    );
    expect(writePerms).toHaveBeenCalledWith('denied');
  });

  it('prompts on unprompted and persists granted on accept', async () => {
    const lib = fakeLib({ status: 'not determined', afterRequest: 'authorized' });
    const writePerms = vi.fn();
    expect(await requestContactsAccess({ writePerms, permissions: lib })).toBe('granted');
    expect(writePerms).toHaveBeenCalledWith('granted');
  });

  it('persists denied + opens System Settings when prompt rejected', async () => {
    const lib = fakeLib({ status: 'not determined', afterRequest: 'denied' });
    const openExternal = vi.fn();
    const writePerms = vi.fn();
    expect(await requestContactsAccess({ writePerms, openExternal, permissions: lib })).toBe('denied');
    expect(writePerms).toHaveBeenCalledWith('denied');
    expect(openExternal).toHaveBeenCalledOnce();
  });
});
