/**
 * Every user-facing status string, pinned to the text it had before task 12.4
 * moved it into a status module (the one intended change, the Apple Calendar
 * access message, is pinned in apple-calendar/status.test.ts), plus the one
 * permission rule and the pure failure mappers.
 */
import { describe, expect, it } from 'vitest';
import * as shared from './status';
import * as mail from './apple-mail/status';
import * as contacts from './apple-contacts/status';
import * as messages from './imessage/status';
import * as google from './google/status';

describe('status text is unchanged by the move', () => {
  it('shared', () => {
    expect(shared.CLEANUP_PENDING_MSG).toBe('Imported data is still being deleted; Brief will retry.');
    expect(shared.NATIVE_BINDING_UNAVAILABLE).toBe('Native binding unavailable; rebuild required.');
    expect(shared.FULL_DISK_ACCESS_REQUIRED).toBe('Full Disk Access required');
    expect(shared.STORE_IMPORT_CANCELLED).toBe(
      'Import cancelled; automatic checks paused until Reimport; imported records kept',
    );
    expect(shared.IMPORT_PAUSED).toBe('Import paused — click Connect to resume');
  });
  it('Apple Mail, Apple Contacts and iMessage', () => {
    expect(mail.MAIL_NOT_SET_UP).toBe('Apple Mail is not set up on this Mac');
    expect(contacts.CONTACTS_IMPORT_CANCELLED).toBe('Import cancelled; committed source cards retained');
    expect(contacts.CONTACTS_GRANT_NEEDED).toBe('Allow Contacts access to resume importing');
    expect(contacts.CONTACTS_CLEANUP_PENDING).toBe(
      'Contacts source cleanup pending; retry Disconnect or restart Brief',
    );
    expect(contacts.CONTACTS_REIMPORT_NEEDED).toBe('Reimport Contacts to use source storage');
    expect(contacts.CONTACTS_NOT_ENABLED).toBe('Contacts source not enabled');
    expect(messages.MESSAGES_NOT_SET_UP).toBe('iMessage not set up on this Mac');
    expect(messages.RECONNECT_STORE).toBe('Reconnect Messages to import this store');
  });
  it('Google', () => {
    expect(google.GMAIL_NO_SAFE_STORAGE).toBe(
      'Encrypted storage unavailable — Brief cannot keep Google tokens without it',
    );
    expect(google.GMAIL_NOT_CONFIGURED).toBe(
      'Gmail not configured — set BRIEF_GMAIL_OAUTH_CLIENT_ID and BRIEF_GMAIL_OAUTH_CLIENT_SECRET in .env (see docs/BUILD.md → Google Cloud OAuth client)',
    );
    expect(google.CONTACTS_IMPORT_FAILED).toBe('Google Contacts import failed');
    expect(google.GOOGLE_ACCOUNT_NEEDS_RECONNECT).toBe('Google access expired or was revoked — reconnect this account');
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
  it('a permission failure shows its safe code; anything else its text', () => {
    expect(messages.importFailure(Object.assign(new Error('x'), { code: 'EACCES' }))).toEqual({
      status: 'permission-denied',
      message: 'EACCES',
    });
    expect(messages.importFailure(new Error('helper exited'))).toEqual({ status: 'error', message: 'helper exited' });
  });
});

describe('Gmail failures', () => {
  const named = (name: string, message = 'm') => Object.assign(new Error(message), { name });
  it('maps each sign-in outcome to its row', () => {
    expect(google.gmailFailure(named('GmailAuthRevokedError', 'revoked'))).toEqual({
      kind: 'revoked',
      message: 'revoked',
    });
    expect(google.gmailFailure(named('GmailConsentDeclinedError', 'declined'))).toEqual({
      kind: 'row',
      status: 'permission-denied',
      message: 'declined',
    });
    expect(google.gmailFailure(named('GmailAuthCancelledError'))).toEqual({ kind: 'row', status: 'not-connected' });
    expect(google.gmailFailure(named('GmailAuthTimeoutError', 'Sign-in timed out'))).toEqual({
      kind: 'row',
      status: 'error',
      message: 'Sign-in timed out',
    });
  });
  it('a network outage says Brief retries; anything else is logged and shown', () => {
    expect(google.gmailFailure(new TypeError('fetch failed'))).toEqual({
      kind: 'row',
      status: 'error',
      message: 'Offline — will retry on next launch (fetch failed)',
    });
    expect(google.gmailFailure(Object.assign(new Error('x'), { cause: { code: 'ENOTFOUND' } }))).toMatchObject({
      message: 'Offline — will retry on next launch (x)',
    });
    expect(google.gmailFailure(new Error('gog exited 1'))).toEqual({
      kind: 'row',
      status: 'error',
      message: 'gog exited 1',
      log: 'gog exited 1',
    });
  });
});
