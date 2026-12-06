import { describe, expect, it } from 'vitest';

import {
  GMAIL_NOT_CONFIGURED,
  googleCalendarFailure,
  gmailFailure,
  gmailNotConfiguredText,
  isGmailNotConfigured,
} from './status';

import { safeSyncError } from '../../sourceSyncErrors';

import { GogBinaryMissingError, GmailRateLimitError } from '../../../connectors/gmail/gog-process';

import { GoogleCalendarError } from '../../../connectors/google-calendar/errors';

import { GmailAuthRevokedError } from '../../../connectors/gmail/auth';

/** What a worker error looks like in main: the class is gone, the name and message survive. */

const crossed = (err: Error) => Object.assign(new Error(err.message), { name: err.name });

describe('googleCalendarFailure', () => {
  it('treats only a revoked credential as affecting both sources', () => {
    expect(googleCalendarFailure(crossed(new GmailAuthRevokedError('invalid_grant')))).toEqual({ kind: 'revoked' });

    for (const code of [
      'google-calendar-api-disabled',

      'google-calendar-rate-limited',

      'google-calendar-unavailable',

      'google-calendar-account-mismatch',
    ] as const)
      expect(googleCalendarFailure(crossed(new GoogleCalendarError(code as never, 403))).kind, code).toBe('error');
  });

  it('maps lost Calendar access to "Add Google Calendar", and names the disabled API', () => {
    expect(googleCalendarFailure(crossed(new GoogleCalendarError('google-calendar-permission-denied', 403)))).toEqual({
      kind: 'scope-missing',
    });

    expect(googleCalendarFailure(crossed(new GoogleCalendarError('google-calendar-api-disabled', 403)))).toMatchObject({
      message: expect.stringContaining('API is not enabled'),
    });

    expect(googleCalendarFailure(new Error('google-calendar-account-mismatch'))).toMatchObject({
      kind: 'error',

      logCode: 'google-calendar-account-mismatch',
    });
  });

  it('never echoes an unknown message, which could carry provider text', () => {
    expect(googleCalendarFailure(new Error('something with event text in it'))).toEqual({
      kind: 'error',

      logCode: null,

      message: 'Google Calendar import failed',
    });
  });
});

describe('Gmail status after worker serialization', () => {
  it('describes a missing helper without showing a path or generic check failure', () => {
    const safe = safeSyncError(new GogBinaryMissingError('/private-token/helper'));

    const failure = gmailFailure(Object.assign(new Error(safe.message), safe));

    expect(failure).toMatchObject({
      kind: 'row',

      status: 'error',

      message: 'Gmail helper is unavailable — repair the local helper installation and retry.',
    });

    expect(JSON.stringify(failure)).not.toContain('private-token');
  });

  it('describes rate limiting without showing the provider response or generic check failure', () => {
    const safe = safeSyncError(new GmailRateLimitError('getProfile', 'Bearer private-token provider response'));

    const failure = gmailFailure(Object.assign(new Error(safe.message), safe));

    expect(failure).toMatchObject({
      kind: 'row',

      status: 'error',

      message: 'Google is limiting Gmail requests — imported messages are kept; Brief will retry.',
    });

    expect(JSON.stringify(failure)).not.toContain('private-token');
  });
});

it('shows Gmail server outages as temporary unavailability after worker serialization', () => {
  const safe = safeSyncError(Object.assign(new Error('private'), { name: 'GmailTransientError' }));

  expect(gmailFailure(Object.assign(new Error(safe.message), safe))).toMatchObject({
    kind: 'row',
    message: 'Gmail is temporarily unavailable — imported messages are kept; Brief will retry.',
  });
});

describe('gmailNotConfiguredText', () => {
  it('tells a packaged build to be rebuilt, without pointing at a .env it does not have', () => {
    const text = gmailNotConfiguredText(true);
    expect(text).toBe('This build of Brief has no Google sign-in configured. Rebuild it with a Google OAuth client.');
    expect(text).not.toContain('.env');
  });

  it('keeps the dev text', () => {
    expect(gmailNotConfiguredText(false)).toBe(GMAIL_NOT_CONFIGURED);
    expect(GMAIL_NOT_CONFIGURED).toBe(
      'Gmail not configured — set BRIEF_GMAIL_OAUTH_CLIENT_ID and BRIEF_GMAIL_OAUTH_CLIENT_SECRET in .env (see docs/BUILD.md → Google Cloud OAuth client)',
    );
  });

  it('recognizes both texts as the unconfigured refusal', () => {
    expect(isGmailNotConfigured(gmailNotConfiguredText(true))).toBe(true);
    expect(isGmailNotConfigured(gmailNotConfiguredText(false))).toBe(true);
    expect(isGmailNotConfigured('reconnect-needed')).toBe(false);
    expect(isGmailNotConfigured(undefined)).toBe(false);
  });
});
