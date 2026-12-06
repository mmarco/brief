import { describe, expect, it } from 'vitest';
import { probeMailAccess } from './permission.js';
import type { MacPermissionsLib } from '../_macPermissions.js';

function fakeLib(fdaStatus: string): MacPermissionsLib {
  return {
    getAuthStatus: () => fdaStatus,
    askForContactsAccess: async () => 'denied',
    askForCalendarAccess: async () => 'denied',
  };
}

describe('probeMailAccess', () => {
  it('returns granted when the open call succeeds', () => {
    const result = probeMailAccess({
      mailIndexPath: '/tmp/never-read',
      open: () => undefined,
    });
    expect(result).toBe('granted');
  });

  it('returns permission-denied on EPERM', () => {
    const result = probeMailAccess({
      mailIndexPath: '/tmp/blocked',
      open: () => {
        throw new Error('EPERM: operation not permitted');
      },
    });
    expect(result).toBe('permission-denied');
  });

  it('returns permission-denied on EACCES', () => {
    const result = probeMailAccess({
      mailIndexPath: '/tmp/blocked',
      open: () => {
        throw new Error('EACCES: permission denied');
      },
    });
    expect(result).toBe('permission-denied');
  });

  it('returns mail-not-set-up on ENOENT when FDA reports granted', () => {
    const result = probeMailAccess({
      mailIndexPath: '/tmp/missing',
      open: () => {
        throw new Error('ENOENT: no such file or directory');
      },
      permissions: fakeLib('authorized'),
    });
    expect(result).toBe('mail-not-set-up');
  });

  it('returns permission-denied on ENOENT when FDA is denied (avoids mis-blaming user)', () => {
    const result = probeMailAccess({
      mailIndexPath: '/tmp/missing',
      open: () => {
        throw new Error('ENOENT: no such file');
      },
      permissions: fakeLib('denied'),
    });
    expect(result).toBe('permission-denied');
  });

  it('returns mail-not-set-up on ENOENT when loadPermissions itself throws (off-darwin)', () => {
    const result = probeMailAccess({
      mailIndexPath: '/tmp/missing',
      open: () => {
        throw new Error('ENOENT');
      },
      permissions: {
        getAuthStatus: () => {
          throw new Error('node-mac-permissions unavailable');
        },
        askForContactsAccess: async () => 'denied',
        askForCalendarAccess: async () => 'denied',
      },
    });
    expect(result).toBe('mail-not-set-up');
  });
});
