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
      'admin-approval-needed': ['copy-approval', 'try-again'],
      'reconnect-needed': ['reconnect'],
      'scope-missing': ['connect'],
      paused: ['connect'],
      'disconnected-retained': ['connect', 'delete'],
      'cleanup-pending': [],
      available: [],
      'permission-denied': [],
      'account-missing': [],
      'link-lost': [],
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
    expect(MICROSOFT_ACCOUNT_STATE['admin-approval-needed']).toBe('Needs admin approval');
    expect(microsoftActionLabel('cancel')).toBe('Cancel');
    expect(microsoftActionLabel('copy-approval')).toBe('Copy approval link');
    expect(microsoftActionLabel('try-again')).toBe('Try again');
  });
});
