/** A Microsoft account's Outlook Mail row: its words and the actions each state allows. */
import { describe, expect, it } from 'vitest';
import type { Account } from './settingsBrands.js';
import { MICROSOFT_ACCOUNT_STATE, microsoftAccountActions, microsoftActionLabel } from './microsoftAccountStates.js';

const row = (state: Account['state'], extra: Partial<Pick<Account, 'id' | 'count'>> = {}) => ({
  id: 'o1',
  count: 3,
  state,
  ...extra,
});

// Value: protects=the Outlook Mail row offers exactly the actions its state allows, as Gmail's rows do
// (specs/settings-brand-accounts "The Microsoft page"); fails_when=a state gains or loses an action, an importing
// account has no Cancel, or Delete is offered without imported data; why_new=add-microsoft-outlook-mail 9.2 review; seam=none
describe('microsoftAccountActions', () => {
  it('gives every account state its actions', () => {
    const expected: Record<Account['state'], string[]> = {
      connected: ['reimport'],
      importing: ['cancel', 'reimport'],
      interrupted: ['reimport'],
      'reconnect-needed': ['reconnect'],
      'sign-in-needed': ['reconnect'],
      'sign-in-again': ['reconnect'],
      'needs-update': [],
      paused: ['connect'],
      'disconnected-retained': ['connect', 'delete'],
      'cleanup-pending': [],
      available: ['connect'],
      'permission-denied': [],
      unavailable: [],
      replaced: [],
    };
    for (const [state, actions] of Object.entries(expected) as Array<[Account['state'], string[]]>)
      expect(microsoftAccountActions(row(state)), state).toEqual(actions);
  });

  it('offers Delete on a retained account only when it holds imported data', () => {
    expect(microsoftAccountActions(row('disconnected-retained', { count: 0 }))).toEqual(['connect']);
    expect(microsoftAccountActions(row('disconnected-retained', { id: '' }))).toEqual(['connect']);
  });

  it('names every state and action', () => {
    for (const [state, words] of Object.entries(MICROSOFT_ACCOUNT_STATE))
      expect(words.length, state).toBeGreaterThan(0);
    expect(MICROSOFT_ACCOUNT_STATE.available).toBe('Signed in, not imported');
    expect(microsoftActionLabel('cancel')).toBe('Cancel');
  });
});

// Value: protects=microsoft-accounts "Each Microsoft source reports one connection state" on the browser path; fails_when=a
// connection state has no words of its own or an import action; why_new=add-browser-session-sources 7.4; seam=none
describe('the 4 connection states of a Microsoft account (add-browser-session-sources 7.4)', () => {
  it('names each state and offers only Reconnect, or no action for a changed page', () => {
    expect(MICROSOFT_ACCOUNT_STATE.connected).toBe('Connected');
    expect(MICROSOFT_ACCOUNT_STATE['sign-in-needed']).toBe('Sign-in needed');
    expect(MICROSOFT_ACCOUNT_STATE['sign-in-again']).toBe('Sign in again');
    expect(MICROSOFT_ACCOUNT_STATE['needs-update']).toBe('Brief needs an update');
    expect(microsoftAccountActions(row('sign-in-needed'))).toEqual(['reconnect']);
    expect(microsoftAccountActions(row('sign-in-again'))).toEqual(['reconnect']);
    expect(microsoftAccountActions(row('needs-update'))).toEqual([]);
  });
});
