/** A Microsoft account's Outlook Mail row: its words and the actions each state allows. */
import { describe, expect, it } from 'vitest';
import type { Account } from './settingsBrands.js';
import {
  MICROSOFT_ACCOUNT_STATE,
  microsoftAccountActions,
  microsoftActionLabel,
  teamsAccountAvailability,
} from './microsoftAccountStates.js';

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

describe('Teams availability', () => {
  it('keeps Teams off for a work account', () => {
    expect(teamsAccountAvailability({ microsoft: { accountType: 'work', tenantDomain: 'contoso.com' } })).toEqual({
      kind: 'off',
      label: 'Not connected',
      detail: 'Choose a chat or channel, then connect Teams.',
    });
  });

  it('shows Teams import and paused status separately from Outlook', () => {
    const account = { microsoft: { accountType: 'work' as const, tenantDomain: 'contoso.com' } };
    expect(teamsAccountAvailability(account, { state: 'importing', messageCount: 4 } as never).label).toBe(
      'Importing…',
    );
    expect(teamsAccountAvailability(account, { state: 'paused', messageCount: 4 } as never).label).toBe('Paused');
  });

  it('does not offer Teams to a personal or unclassified account', () => {
    expect(teamsAccountAvailability({ microsoft: { accountType: 'personal', tenantDomain: null } }).label).toBe(
      'Requires a work account',
    );
    expect(teamsAccountAvailability({}).kind).toBe('need');
  });
});

it('distinguishes a partial native window from a failed import', () => {
  const result = teamsAccountAvailability(
    { microsoft: { accountType: 'work', tenantDomain: null } },
    {
      state: 'interrupted',
      messageCount: 1,
      conversationCount: 1,
      lastSuccessAt: null,
      errorCode: 'teams-incomplete-page',
    },
  );
  expect(result.label).toBe('Partial history');
  expect(result.detail).toContain('1 message saved.');
  expect(result.detail).not.toContain('Retry');
});

// Value: protects=microsoft-accounts "The Teams row reports history coverage from evidence"; fails_when=the row shows
// Connected while a selected conversation is not complete, hides the count, or names the read-safety case as a
// failure; why_new=import-full-teams-history 5.2; seam=none
describe('Teams history coverage (import-full-teams-history 5.2)', () => {
  const work = { microsoft: { accountType: 'work' as const, tenantDomain: 'contoso.com' } };
  const source = (o: {
    state: 'connected' | 'interrupted';
    errorCode?: string;
    selected: number;
    complete: number;
  }) => ({
    state: o.state,
    messageCount: 32,
    conversationCount: 40,
    lastSuccessAt: null,
    errorCode: o.errorCode ?? null,
    selectedCount: o.selected,
    completeCount: o.complete,
  });

  it('shows Connected with no notice when every selected conversation is complete', () => {
    expect(teamsAccountAvailability(work, source({ state: 'connected', selected: 40, complete: 40 }))).toEqual({
      kind: 'on',
      label: 'Connected',
      detail: '32 messages saved.',
    });
  });

  it('shows Partial history with the count of conversations that are not complete', () => {
    expect(
      teamsAccountAvailability(
        work,
        source({ state: 'interrupted', errorCode: 'teams-partial', selected: 40, complete: 28 }),
      ),
    ).toEqual({
      kind: 'need',
      label: 'Partial history',
      detail: '32 messages saved. 12 of 40 conversations are not complete.',
    });
    expect(teamsAccountAvailability(work, source({ state: 'connected', selected: 40, complete: 39 }))).toEqual({
      kind: 'need',
      label: 'Partial history',
      detail: '32 messages saved. 1 of 40 conversations is not complete.',
    });
  });

  it('says that Brief reads only what Teams has loaded while the unread-position check has not passed', () => {
    expect(
      teamsAccountAvailability(
        work,
        source({ state: 'interrupted', errorCode: 'teams-read-safety-unverified', selected: 40, complete: 0 }),
      ),
    ).toEqual({
      kind: 'need',
      label: 'Partial history',
      detail: '32 messages saved. Brief reads only the messages that Teams has already loaded.',
    });
  });

  it('says the same while another Microsoft account of the shared browser profile uses Teams', () => {
    expect(
      teamsAccountAvailability(
        work,
        source({ state: 'interrupted', errorCode: 'teams-history-shared-profile', selected: 40, complete: 0 }),
      ),
    ).toEqual({
      kind: 'need',
      label: 'Partial history',
      detail: '32 messages saved. Brief reads only the messages that Teams has already loaded.',
    });
  });

  it('reads a stopped import plainly, with the saved count', () => {
    expect(
      teamsAccountAvailability(
        work,
        {
          ...source({ state: 'interrupted', errorCode: 'teams-history-interrupted', selected: 40, complete: 40 }),
          nextCheckAt: 301000,
        },
        1000,
      ),
    ).toEqual({ kind: 'need', label: 'Check interrupted', detail: '32 messages saved. Next check in 5 min.' });
    expect(
      teamsAccountAvailability(
        work,
        source({ state: 'interrupted', errorCode: 'teams-history-interrupted', selected: 40, complete: 28 }),
      ),
    ).toEqual({ kind: 'err', label: 'Import stopped', detail: '32 messages saved. Retry the import.' });
  });
});
