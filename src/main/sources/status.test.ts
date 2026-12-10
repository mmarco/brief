/**
 * Every user-facing status string, pinned to the text it had before task 12.4
 * moved it into a status module, plus the one permission rule and the pure
 * failure mappers.
 */
import { describe, expect, it } from 'vitest';
import * as shared from './status';
import * as messages from './imessage/status';
import * as google from './google/status';

describe('status text is unchanged by the move', () => {
  it('shared', () => {
    expect(shared.CLEANUP_PENDING_MSG).toBe('Imported data is still being deleted; Brief will retry.');
    expect(shared.FULL_DISK_ACCESS_REQUIRED).toBe('Full Disk Access required');
    expect(shared.IMPORT_PAUSED).toBe('Import paused — click Connect to resume');
  });
  it('iMessage', () => {
    expect(messages.MESSAGES_NOT_SET_UP).toBe('iMessage not set up on this Mac');
    expect(messages.RECONNECT_STORE).toBe('Reconnect Messages to import this store');
  });
  it('Google', () => {
    expect(google.GOOGLE_SIGN_IN_IN_PROGRESS).toBe(
      'A Google sign-in is already in progress. Finish or cancel it first.',
    );
  });
});

describe('isPermissionFailure: one rule for every source', () => {
  it('reads what any of the four former variants read as a permission problem', () => {
    for (const text of [
      'EPERM: operation not permitted',
      'EACCES: permission denied',
      'access denied',
      'Contacts permission missing',
      'Error: DENIED',
    ])
      expect(shared.isPermissionFailure(new Error(text)), text).toBe(true);
  });
  it('leaves every other failure an error', () => {
    for (const text of ['ENOENT: no such file', 'database is locked', 'mail-store-reimport-required'])
      expect(shared.isPermissionFailure(new Error(text)), text).toBe(false);
    expect(shared.failureRow(new Error('EPERM'), 'shown')).toEqual({ status: 'permission-denied', message: 'shown' });
    expect(shared.failureRow(new Error('boom'), 'shown')).toEqual({ status: 'error', message: 'shown' });
  });
});

describe('iMessage import failures', () => {
  // A failed import keeps no text: only a lost permission is a state (make-source-imports-resilient 15.4).
  it('tells a lost permission from every other failure, with no text', () => {
    expect(messages.importFailedPermission(Object.assign(new Error('x'), { code: 'EACCES' }))).toBe(true);
    expect(messages.importFailedPermission(new Error('helper exited'))).toBe(false);
    expect(messages).not.toHaveProperty('importFailure');
  });
});
