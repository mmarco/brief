/**
 * What a Google account allows (add-multiple-google-accounts): each state
 * offers only the actions the spec table allows. The rendering of the Google
 * page is in components/settings/BrandPage.test.ts.
 */
import { it, expect } from 'vitest';

it('uses shared consent for one-time review and star-only gaps without reconnecting retained accounts', () => {
  expect(googleGrantSource([{ source: 'gmail', state: 'connected', googleConsentReview: true }])).toBe('gmail');
  expect(googleGrantSource([{ source: 'gmail', state: 'connected', gmailStarSync: 'not-enabled' }])).toBe('gmail');
  expect(googleGrantSource([{ source: 'gmail', state: 'disconnected-retained' }])).toBeNull();
});
import {
  GOOGLE_ACCOUNT_STATE,
  googleAccountActions,
  googleGrantSource,
  type GoogleAccountState,
} from './googleAccountStates';
import type { ConnectorState } from '../../../shared/web/types';

type Account = NonNullable<ConnectorState['accounts']>[number];

it('offers each state only the actions the spec table allows', () => {
  const at = (state: Account['state'], count = 3) => googleAccountActions({ id: 'a', state, count });
  expect(at('importing')).toEqual(['cancel', 'reimport', 'disconnect']);
  expect(at('connected')).toEqual(['reimport', 'disconnect']);
  expect(at('interrupted')).toEqual(['reimport', 'disconnect']);
  expect(at('scope-missing')).toEqual([]);
  expect(at('reconnect-needed')).toEqual([]);
  expect(at('paused')).toEqual(['connect']);
  expect(at('available')).toEqual(['connect']);
  expect(at('disconnected-retained')).toEqual(['reimport', 'delete']);
  expect(at('disconnected-retained', 0)).toEqual(['reimport']);
  expect(at('cleanup-pending')).toEqual([]);
  for (const state of Object.keys(GOOGLE_ACCOUNT_STATE) as GoogleAccountState[])
    expect(GOOGLE_ACCOUNT_STATE[state], state).toBeTruthy();
});

it("sends Grant access to all through the account's first app that needs Google's consent", () => {
  expect(
    googleGrantSource([
      { source: 'gmail', state: 'connected' },
      { source: 'google-calendar', state: 'paused' },
      { source: 'google-contacts', state: 'scope-missing' },
      { source: 'google-drive', state: 'reconnect-needed' },
    ]),
  ).toBe('google-contacts');
  expect(googleGrantSource([{ source: 'gmail', state: 'reconnect-needed' }])).toBe('gmail');
  expect(
    googleGrantSource([
      { source: 'gmail', state: 'connected' },
      { source: 'google-drive', state: 'available' },
    ]),
  ).toBeNull();
});
