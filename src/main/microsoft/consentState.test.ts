import { describe, expect, it } from 'vitest';
import { MicrosoftAuthError } from './authPort';
import { consentStateOf, isKnownRefusal } from './consentState';

describe('consentStateOf (D135)', () => {
  it.each([
    ['AADSTS90094', 'admin-approval-needed'],
    ['AADSTS90095', 'admin-approval-needed'],
    ['AADSTS900941', 'admin-approval-needed'],
    ['invalid_grant', 'reconnect-needed'],
    ['AADSTS700082', 'reconnect-needed'],
    ['AADSTS50173', 'reconnect-needed'],
    ['access_denied', 'permission-missing'],
    ['AADSTS65004', 'permission-missing'],
    ['AADSTS12345', 'permission-missing'],
  ] as const)('%s is %s', (code, state) => expect(consentStateOf(new MicrosoftAuthError(code))).toBe(state));
  it('a claims challenge asks to reconnect', () =>
    expect(consentStateOf(new MicrosoftAuthError('interaction_required', '{"access_token":{}}'))).toBe(
      'reconnect-needed',
    ));
  it.each([
    ['AADSTS70043', 'invalid_grant'],
    ['AADSTS50133', 'invalid_grant'],
    ['AADSTS50158', 'interaction_required'],
    ['refresh_token_expired', 'refresh_token_expired'],
    ['no_tokens_found', 'no_tokens_found'],
    ['no_account_in_silent_flow', 'no_account_in_silent_flow'],
  ] as const)('%s with OAuth error %s asks to reconnect', (code, oauth) =>
    expect(consentStateOf(new MicrosoftAuthError(code, null, oauth))).toBe('reconnect-needed'),
  );
  it('a claims challenge asks to reconnect whatever its codes', () =>
    expect(consentStateOf(new MicrosoftAuthError('AADSTS12345', '{"access_token":{}}', 'invalid_client'))).toBe(
      'reconnect-needed',
    ));
  it('admin approval wins over reconnect', () =>
    expect(consentStateOf(new MicrosoftAuthError('AADSTS90094', '{"access_token":{}}', 'invalid_grant'))).toBe(
      'admin-approval-needed',
    ));
  it('an unlisted AADSTS code under access_denied is permission missing', () =>
    expect(consentStateOf(new MicrosoftAuthError('AADSTS65004', null, 'access_denied'))).toBe('permission-missing'));
  it('anything that is not an auth error is permission missing', () =>
    expect(consentStateOf(new Error('boom'))).toBe('permission-missing'));
});

describe('isKnownRefusal (D135)', () => {
  it.each([
    ['AADSTS90094', 'access_denied'],
    ['AADSTS700082', 'invalid_grant'],
    ['AADSTS50158', 'interaction_required'],
    ['no_tokens_found', 'no_tokens_found'],
    ['access_denied', 'access_denied'],
    ['AADSTS65004', 'access_denied'],
  ] as const)('%s (%s) is a refusal', (code, oauth) =>
    expect(isKnownRefusal(new MicrosoftAuthError(code, null, oauth))).toBe(true),
  );
  it.each([
    ['server_error', 'server_error'],
    ['temporarily_unavailable', 'temporarily_unavailable'],
    ['unknown', 'unknown'],
    ['network_error', 'network_error'],
    ['AADSTS12345', 'invalid_request'],
  ] as const)('%s (%s) says nothing about the grant', (code, oauth) =>
    expect(isKnownRefusal(new MicrosoftAuthError(code, null, oauth))).toBe(false),
  );
  it('a claims challenge is a refusal; a plain error is not', () => {
    expect(isKnownRefusal(new MicrosoftAuthError('AADSTS12345', '{"access_token":{}}', 'invalid_client'))).toBe(true);
    expect(isKnownRefusal(new Error('boom'))).toBe(false);
  });
});
