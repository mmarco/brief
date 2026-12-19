import { describe, expect, it } from 'vitest';
import type { ConnectorState } from '../../../shared/web/types';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus';
import { appStatus, brandIndexSummary, brandViews } from './settingsBrands';

const row = (id: ConnectorState['id'], accounts: NonNullable<ConnectorState['accounts']>): ConnectorState => ({
  id,
  status: 'connected',
  accounts,
});

const account = (id: string, key: string, label = 'Same name') => ({
  id,
  key,
  label,
  state: 'connected' as const,
  count: 0,
});

describe('brand account groups', () => {
  it('keeps empty brands and the approved brand order on each platform', () => {
    expect(brandViews([]).map((brand) => brand.id)).toEqual([
      'apple',
      'google',
      'microsoft',
      'whatsapp',
      'slack',
      'obsidian',
    ]);
    expect(brandViews([], 'win32').map((brand) => brand.id)).toEqual([
      'google',
      'microsoft',
      'whatsapp',
      'slack',
      'obsidian',
    ]);
    expect(brandIndexSummary(brandViews([]).find((brand) => brand.id === 'google')!)).toEqual({
      kind: 'off',
      text: 'Not connected',
    });
  });

  it('counts grouped accounts once and distinguishes a kept account', () => {
    const google = brandViews([
      row('gmail', [
        account('mail', 'active@example.com'),
        { ...account('old', 'kept@example.com'), state: 'disconnected-retained' },
      ]),
      row('google-calendar', [account('calendar', 'active@example.com')]),
    ]).find((brand) => brand.id === 'google')!;
    expect(brandIndexSummary(google)).toEqual({ kind: 'on', text: '1 connected · 1 kept' });
  });

  it('puts device permission above connected accounts without counting the device as an iCloud account', () => {
    const apple = brandViews([
      row('apple-mail', [account('mail', 'me@icloud.com')]),
      { id: 'imessage', status: 'permission-denied' },
    ]).find((brand) => brand.id === 'apple')!;
    expect(brandIndexSummary(apple)).toEqual({ kind: 'need', text: '1 account · Full Disk Access needed' });
  });

  it('keeps the recovery reason when the account needs a Brief update', () => {
    const brand = brandViews([
      row('outlook-mail', [{ ...account('one', 'one@example.com'), state: 'needs-update' }]),
    ]).find((b) => b.id === 'microsoft')!;
    expect(brandIndexSummary(brand)).toEqual({ kind: 'err', text: '1 account · Brief needs an update' });
  });

  it('counts importing accounts only once', () => {
    const brand = brandViews([
      row('outlook-mail', [{ ...account('one', 'one@example.com'), state: 'importing' }]),
    ]).find((b) => b.id === 'microsoft')!;
    expect(brandIndexSummary(brand)).toEqual({ kind: 'busy', text: '1 account · 1 importing' });
  });

  it('counts paused Slack workspaces once', () => {
    const slack = brandViews([
      row('slack', [
        account('one', 'slack:T1:U1'),
        {
          ...account('two', 'slack:T2:U2'),
          slack: { pausedUntil: 1_900_000_000_000, needsSelection: false, windowDays: 365, reclaim: null },
        },
      ]),
    ]).find((brand) => brand.id === 'slack')!;
    expect(brandIndexSummary(slack)).toEqual({ kind: 'busy', text: '2 workspaces · 1 paused by Slack' });
  });

  it('surfaces a current import failure from sync even while the account is connected', () => {
    const microsoft = brandViews([row('outlook-mail', [account('one', 'one@example.com')])]).find(
      (brand) => brand.id === 'microsoft',
    )!;
    const sync: SourceSyncSnapshot = {
      source: 'outlook-mail',
      accountId: 'one',
      label: null,
      enabled: true,
      status: 'waiting-to-retry',
      lastAttemptAt: null,
      lastSuccessAt: null,
      nextEligibleAt: null,
      errorCode: 'outlook-mail-conversation-unavailable',
      filePending: 0,
      fileFailed: 0,
      projectionPending: 0,
      projectionFailed: 0,
    };
    expect(brandIndexSummary(microsoft, [sync])).toEqual({ kind: 'err', text: '1 account · Import stopped' });
  });

  it('includes current sync sign-in loss in the brand summary', () => {
    const microsoft = brandViews([
      row('outlook-mail', [account('one', 'one@example.com'), account('two', 'two@example.com')]),
    ]).find((brand) => brand.id === 'microsoft')!;
    const sync: SourceSyncSnapshot = {
      source: 'outlook-mail',
      accountId: 'two',
      label: null,
      enabled: true,
      status: 'reconnect-required',
      lastAttemptAt: null,
      lastSuccessAt: null,
      nextEligibleAt: null,
      errorCode: null,
      filePending: 0,
      fileFailed: 0,
      projectionPending: 0,
      projectionFailed: 0,
    };
    expect(brandIndexSummary(microsoft, [sync])).toEqual({ kind: 'need', text: '2 accounts · 1 needs sign-in' });
  });

  it('groups current and retained Apple memberships by exact stored identity and reports lost device access', () => {
    const apple = brandViews([
      row('apple-calendar', [account('cal', 'shared')]),
      {
        id: 'apple-mail',
        status: 'permission-denied',
        retainedAccounts: [{ id: 'mail', key: 'shared', label: 'Work', enabled: true, count: 1, cleanup: null }],
      },
    ]).find((brand) => brand.id === 'apple')!;
    expect(apple.blocks).toHaveLength(1);
    expect(apple.blocks[0]?.members).toEqual(
      expect.arrayContaining([
        { source: 'apple-calendar', accountId: 'cal' },
        { source: 'apple-mail', accountId: 'mail' },
      ]),
    );
    expect(apple.blocks[0]?.summary.kind).toBe('need');
  });
  it('keeps equal-name Apple identities apart and groups exact identities across apps', () => {
    const apple = brandViews([
      row('apple-mail', [account('mail-a', 'identity-a'), account('mail-b', 'identity-b')]),
      row('apple-calendar', [account('calendar-a', 'identity-a')]),
    ]).find((entry) => entry.id === 'apple')!;
    expect(apple.blocks).toHaveLength(2);
    expect(apple.blocks[0]?.members).toEqual([
      { source: 'apple-mail', accountId: 'mail-a' },
      { source: 'apple-calendar', accountId: 'calendar-a' },
    ]);
    expect(apple.blocks[1]?.members).toEqual([{ source: 'apple-mail', accountId: 'mail-b' }]);
  });

  it('reports the affected Google account and only its actual members', () => {
    const google = brandViews([
      row('gmail', [account('mail-a', 'first@example.com'), account('mail-b', 'second@example.com')]),
      row('google-calendar', [account('calendar-a', 'first@example.com')]),
    ]).find((entry) => entry.id === 'google')!;
    expect(google.blocks[0]?.members).toEqual([
      { source: 'gmail', accountId: 'mail-a' },
      { source: 'google-calendar', accountId: 'calendar-a' },
    ]);
    expect(google.blocks[1]?.members).toEqual([{ source: 'gmail', accountId: 'mail-b' }]);
    expect(google.blocks[0]?.summary.kind).toBe('on');
  });

  it('names an app that needs sign-in on its account while ignoring synthetic absent apps', () => {
    const google = brandViews([
      row('gmail', [account('mail-a', 'first@example.com')]),
      row('google-calendar', [{ ...account('calendar-a', 'first@example.com'), state: 'sign-in-needed' }]),
    ]).find((entry) => entry.id === 'google')!;
    expect(google.blocks[0]?.summary).toMatchObject({ kind: 'need' });
    expect(google.blocks[0]?.summary.text).toMatch(/Calendar/);
    const gmailOnly = brandViews([row('gmail', [account('mail-b', 'second@example.com')])]).find(
      (entry) => entry.id === 'google',
    )!;
    expect(gmailOnly.blocks[0]?.summary.kind).toBe('on');
  });

  it('keeps a signed-in Microsoft account with no Outlook import visible', () => {
    const microsoft = brandViews([
      row('outlook-mail', [{ ...account('', 'tenant:person@example.com', 'Person'), state: 'available' }]),
    ]).find((entry) => entry.id === 'microsoft')!;
    expect(microsoft.blocks).toHaveLength(1);
    expect(microsoft.blocks[0]?.members).toEqual([]);
  });

  it('uses each Apple app count noun and calls a connected account connected', () => {
    const apple = brandViews([
      row('apple-mail', [{ ...account('mail-id', 'mail-key'), count: 3 }]),
      row('apple-notes', [{ ...account('notes-id', 'notes-key'), count: 3 }]),
      row('apple-calendar', [{ ...account('calendar-id', 'calendar-key'), count: 3 }]),
      row('apple-contacts', [{ ...account('contacts-id', 'contacts-key'), count: 3 }]),
      row('imessage', [{ ...account('messages-id', 'messages-key'), count: 3 }]),
    ]).find((entry) => entry.id === 'apple')!;
    expect(
      Object.fromEntries(apple.blocks.map((block) => [block.apps[0]!.source, appStatus(block.apps[0]!).text])),
    ).toEqual({
      'apple-mail': 'Connected · 3 messages',
      'apple-notes': 'Connected · 3 notes',
      'apple-calendar': 'Connected · 3 events',
      'apple-contacts': 'Connected · 3 cards',
      imessage: 'Connected · 3 messages',
    });
  });

  it('keeps an Apple account fault off the Apps device summary', () => {
    const apple = brandViews([
      row('apple-calendar', [{ ...account('calendar-id', 'calendar-key'), state: 'unavailable' }]),
      { id: 'imessage', status: 'connected', accounts: [] },
    ]).find((entry) => entry.id === 'apple')!;
    expect(apple.blocks[0]?.summary.kind).toBe('err');
    expect(apple.deviceSummary).toMatchObject({ kind: 'on' });
  });
});
