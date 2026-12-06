import { describe, expect, it } from 'vitest';
import type { ConnectorState } from '../../../shared/web/types';
import { appStatus, brandViews } from './settingsBrands';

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

  it('names a real missing grant on its account while ignoring synthetic absent apps', () => {
    const google = brandViews([
      row('gmail', [account('mail-a', 'first@example.com')]),
      row('google-calendar', [{ ...account('calendar-a', 'first@example.com'), state: 'scope-missing' }]),
    ]).find((entry) => entry.id === 'google')!;
    expect(google.blocks[0]?.summary).toMatchObject({ kind: 'need' });
    expect(google.blocks[0]?.summary.text).toMatch(/Calendar/);
    const gmailOnly = brandViews([row('gmail', [account('mail-b', 'second@example.com')])]).find(
      (entry) => entry.id === 'google',
    )!;
    expect(gmailOnly.blocks[0]?.summary.kind).toBe('on');
  });

  it('keeps an ungranted Microsoft sign-in visible with its approval state', () => {
    const microsoft = brandViews([
      row('outlook-mail', [{ ...account('', 'tenant:person@example.com', 'Person'), state: 'admin-approval-needed' }]),
    ]).find((entry) => entry.id === 'microsoft')!;
    expect(microsoft.blocks[0]?.summary).toMatchObject({ kind: 'need' });
    expect(microsoft.blocks[0]?.summary.text).toMatch(/approval/i);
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
      'apple-contacts': 'Connected · 3 contacts',
      imessage: 'Connected · 3 messages',
    });
  });

  it('keeps an Apple account fault off the This Mac device summary', () => {
    const apple = brandViews([
      row('apple-calendar', [{ ...account('calendar-id', 'calendar-key'), state: 'unavailable' }]),
      { id: 'imessage', status: 'connected', accounts: [] },
    ]).find((entry) => entry.id === 'apple')!;
    expect(apple.blocks[0]?.summary.kind).toBe('err');
    expect(apple.deviceSummary).toMatchObject({ kind: 'on' });
  });
});
