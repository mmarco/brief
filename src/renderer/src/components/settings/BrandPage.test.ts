// @vitest-environment jsdom
/**
 * Settings' brand pages (specs/settings-brand-accounts, specs/google-accounts):
 * each account once, an app row per source, only the actions each state
 * allows, and every action the same handler the single Settings page ran.
 */
import React, { act } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConnectorState, Preferences } from '../../../../shared/web/types';
import { BrandPage } from './BrandPage';
import { appStatus, brandViews, type Account } from '../../lib/settingsBrands';
import {
  MICROSOFT_ADMIN_APPROVAL_TEXT,
  MICROSOFT_SIGN_IN_ADMIN_TEXT,
  MICROSOFT_UNAVAILABLE,
} from '../../../../shared/web/microsoft';
import type { SettingsActions } from '../../lib/useSettingsActions';
import { setBriefForTests } from '../../lib/brief.js';
import { copyMicrosoftApprovalLink } from '../../lib/settingsActions/useMicrosoftActions';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const prefs = {
  permissions: { full_disk_access: 'granted', contacts: 'unprompted', calendars: 'granted', automation: 'unprompted' },
} as unknown as Preferences;
function actions(statuses: ConnectorState[], over: Partial<SettingsActions> = {}): SettingsActions {
  return {
    statuses,
    prefs,
    statusAvailability: 'current',
    historyAvailability: 'current',
    busy: false,
    disconnecting: null,
    retentionPending: false,
    syncStatuses: [],
    syncStale: false,
    revokeUrls: {},
    connectingId: null,
    whatsappHistory: {},
    obsidianNotice: null,
    imessageBackfillDays: 365,
    mailBackfillDays: 365,
    gmailBackfillDays: 365,
    whatsappBackfillDays: 365,
    outlookBackfillDays: 365,
    setImessageBackfillDays: vi.fn(),
    setMailBackfillDays: vi.fn(),
    setGmailBackfillDays: vi.fn(),
    setWhatsappBackfillDays: vi.fn(),
    setOutlookBackfillDays: vi.fn(),
    onConnect: vi.fn(async () => {}),
    onCancelConnect: vi.fn(async () => {}),
    onDisconnect: vi.fn(async () => {}),
    onRevoke: vi.fn(async () => {}),
    onRetryRetention: vi.fn(async () => {}),
    setRetention: vi.fn(),
    onObsidian: vi.fn(async () => {}),
    gmailSendingNotices: {},
    onEnableGmailSending: vi.fn(async () => {}),
    gmailStarSyncNotices: {},
    onAllowGmailStarSync: vi.fn(async () => {}),
    outlookStarSyncNotices: {},
    onAllowOutlookStarSync: vi.fn(async () => {}),
    // The real request and clipboard write, so a test sees what reaches brief() and the clipboard.
    copyApprovalLink: copyMicrosoftApprovalLink,
    ...over,
  } as unknown as SettingsActions;
}
function show(
  id: string,
  statuses: ConnectorState[],
  over: Partial<SettingsActions> = {},
  reviewAccount?: string,
): SettingsActions {
  const a = actions(statuses, over);
  act(() =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(BrandPage, {
          brand: brandViews(statuses).find((b) => b.id === id)!,
          actions: a,
          reviewAccount,
        }),
      ),
    ),
  );
  return a;
}
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string): void => act(() => q<HTMLButtonElement>(id)!.click());
/** Opens an app row's More menu from the keyboard and picks one item (rendered in a portal on the body). */
const choose = (menu: string, item: string): void => {
  act(() => {
    const trigger = q<HTMLButtonElement>(menu)!;
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  act(() => document.querySelector<HTMLElement>(`[data-testid="${item}"]`)!.click());
};
const account = (key: string, state: Account['state'], extra: Partial<Account> = {}): Account => ({
  id: `${key}#id`,
  key,
  label: key,
  count: 0,
  state,
  ...extra,
});

describe('Settings foundation boundaries', () => {
  const fields = [
    ['apple', 'imessage', 'imessage-backfill-days', 'imessageBackfillDays', 'setImessageBackfillDays'],
    ['apple', 'apple-mail', 'apple-mail-backfill-days', 'mailBackfillDays', 'setMailBackfillDays'],
    ['google', 'gmail', 'gmail-backfill-days', 'gmailBackfillDays', 'setGmailBackfillDays'],
    ['microsoft', 'outlook-mail', 'outlook-backfill-days', 'outlookBackfillDays', 'setOutlookBackfillDays'],
    ['whatsapp', 'whatsapp', 'whatsapp-backfill-days', 'whatsappBackfillDays', 'setWhatsappBackfillDays'],
    ['slack', 'slack', 'slack-backfill-days', 'slackBackfillDays', 'setSlackBackfillDays'],
  ] as const;

  it.each(fields)('%s retains the native %s default and its numeric callback', (brand, source, id, value, setter) => {
    const change = vi.fn();
    const statuses = [{ id: source, status: 'not-connected' }] as ConnectorState[];
    const overrides = { [value]: 90, [setter]: change };
    const a = show(brand, statuses, overrides);
    const select = q<HTMLSelectElement>(id)!;
    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect(select.labels?.[0]?.control).toBe(select);
    expect(select.labels?.[0]?.textContent).toContain('Import');
    expect(select.value).toBe('90');
    expect(Array.from(select.options, (option) => [option.value, option.textContent])).toEqual([
      ['90', '3 months'],
      ['180', '6 months'],
      ['365', '12 months'],
      ['730', '24 months'],
    ]);
    select.focus();
    show(brand, statuses, overrides);
    expect(q(id)).toBe(select);
    expect(document.activeElement).toBe(select);
    expect(change).not.toHaveBeenCalled();
    act(() => {
      select.value = '730';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(change).toHaveBeenCalledTimes(1);
    expect(change).toHaveBeenCalledWith(730);
    expect(a.onConnect).not.toHaveBeenCalled();
    for (const lock of [{ busy: true }, { statusAvailability: 'unavailable' as const }]) {
      show(brand, statuses, { ...overrides, ...lock });
      expect(q<HTMLSelectElement>(id)!.disabled).toBe(true);
    }
    expect(change).toHaveBeenCalledTimes(1);
  });

  it('keeps workspace labels, focus, values and account callbacks separate from the new-workspace default', () => {
    const onSlackWindow = vi.fn();
    const setSlackBackfillDays = vi.fn();
    const statuses = [
      {
        id: 'slack',
        status: 'connected',
        accounts: [
          account('slack:T1:U1', 'connected', {
            slack: { pausedUntil: null, needsSelection: false, windowDays: 180, reclaim: null, signsOut: true },
          }),
          account('slack:T2:U2', 'connected', {
            slack: { pausedUntil: null, needsSelection: false, windowDays: 365, reclaim: null, signsOut: true },
          }),
        ],
      },
    ] as ConnectorState[];
    const over = { slackBackfillDays: 90, setSlackBackfillDays, onSlackWindow };
    show('slack', statuses, over);
    const first = q<HTMLSelectElement>('slack-window-slack:T1:U1')!;
    const second = q<HTMLSelectElement>('slack-window-slack:T2:U2')!;
    expect([first.value, second.value, q<HTMLSelectElement>('slack-backfill-days')!.value]).toEqual([
      '180',
      '365',
      '90',
    ]);
    expect(first.labels?.[0]?.control).toBe(first);
    expect(second.labels?.[0]?.control).toBe(second);
    expect(first.labels?.[0]).not.toBe(second.labels?.[0]);
    if (first.id || second.id) expect(first.id).not.toBe(second.id);
    first.focus();
    show('slack', statuses, over);
    expect(q('slack-window-slack:T1:U1')).toBe(first);
    expect(document.activeElement).toBe(first);
    expect(onSlackWindow).not.toHaveBeenCalled();
    act(() => {
      first.value = '730';
      first.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onSlackWindow).toHaveBeenCalledTimes(1);
    expect(onSlackWindow).toHaveBeenCalledWith('slack:T1:U1#id', 730);
    expect(second.value).toBe('365');
    expect(setSlackBackfillDays).not.toHaveBeenCalled();
    for (const lock of [{ busy: true }, { statusAvailability: 'unavailable' as const }, { retentionPending: true }]) {
      show('slack', statuses, { ...over, ...lock });
      expect(q<HTMLSelectElement>('slack-window-slack:T1:U1')!.disabled).toBe(true);
      expect(q<HTMLSelectElement>('slack-window-slack:T2:U2')!.disabled).toBe(true);
    }
    expect(onSlackWindow).toHaveBeenCalledTimes(1);
  });

  const menus = [
    ['apple', 'imessage', 'imessage', 'Messages', 'disconnect-imessage', 'Disconnect…'],
    [
      'google',
      'gmail',
      'gmail-first@example.com',
      'Gmail, first@example.com',
      'reimport-gmail-first@example.com',
      'Reimport',
    ],
    [
      'microsoft',
      'outlook-mail',
      'outlook-mail-first@example.com',
      'Outlook Mail, first@example.com',
      'reimport-outlook-mail-first@example.com',
      'Reimport',
    ],
  ] as const;
  it.each(menus)('%s More keeps its explicit %s action boundary', (brand, source, suffix, label, item, text) => {
    const statuses = [
      {
        id: source,
        status: 'connected',
        ...(brand === 'apple'
          ? {}
          : {
              accounts: [account('first@example.com', 'connected'), account('second@example.com', 'connected')],
            }),
      },
    ] as ConnectorState[];
    const a = show(brand, statuses);
    const trigger = q<HTMLButtonElement>(`more-${suffix}`)!;
    expect(trigger.textContent).toContain('More');
    expect(trigger.type).toBe('button');
    expect(trigger.getAttribute('aria-label')).toBe(`More actions for ${label}`);
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(a.onConnect).not.toHaveBeenCalled();
    expect(a.onDisconnect).not.toHaveBeenCalled();
    const items = Array.from(document.querySelectorAll('[role="menuitem"]'));
    expect(items.map((element) => element.textContent)).toEqual([text]);
    act(() => document.querySelector<HTMLElement>(`[data-testid="${item}"]`)!.click());
    if (brand === 'apple') {
      expect(a.onDisconnect).toHaveBeenCalledTimes(1);
      expect(a.onDisconnect).toHaveBeenCalledWith('imessage');
    } else {
      expect(a.onConnect).toHaveBeenCalledTimes(1);
      expect(a.onConnect).toHaveBeenCalledWith(source, 'first@example.com');
    }
    for (const lock of [{ busy: true }, { statusAvailability: 'unavailable' as const }, { retentionPending: true }]) {
      show(brand, statuses, lock);
      expect(q<HTMLButtonElement>(`more-${suffix}`)!.disabled).toBe(brand !== 'apple' || !('retentionPending' in lock));
    }
  });

  it('omits More when the current state offers no menu items', () => {
    show('google', [
      { id: 'gmail', status: 'not-connected', accounts: [account('new@example.com', 'scope-missing', { id: '' })] },
    ] as ConnectorState[]);
    expect(q('more-gmail-new@example.com')).toBeNull();
  });
});

describe('Google', () => {
  const statuses: ConnectorState[] = [
    {
      id: 'gmail',
      status: 'connected',
      accounts: [
        account('me@gmail.com', 'connected', { count: 120 }),
        account('me@work.com', 'reconnect-needed', {
          count: 4,
          message: 'Google access expired or was revoked — reconnect this account',
        }),
      ],
    },
    {
      id: 'google-calendar',
      status: 'connected',
      accounts: [account('me@gmail.com', 'connected', { count: 9 }), account('me@work.com', 'importing', { count: 4 })],
    },
    { id: 'google-contacts', status: 'connected', accounts: [account('me@gmail.com', 'scope-missing', { id: '' })] },
    {
      id: 'google-drive',
      status: 'not-connected',
      accounts: [account('me@gmail.com', 'disconnected-retained', { count: 12 })],
    },
  ];

  it('keeps the account Content link in its header and Add after account content', () => {
    show('google', statuses);
    const block = q('google-account-me@gmail.com')!;
    const link = block.querySelector<HTMLAnchorElement>('.settings-account__content')!;
    expect(block.querySelector('.settings-account__head')?.contains(link)).toBe(true);
    expect(link.getAttribute('href')).toContain('scopeAccount=key%3Ame%40gmail.com');
    const add = q('add-google-account')!;
    expect(block.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows each Google account once, with an app row for each Google source', () => {
    show('google', statuses);
    for (const key of ['me@gmail.com', 'me@work.com']) {
      const block = q(`google-account-${key}`)!;
      expect(block.querySelectorAll('.settings-app')).toHaveLength(4);
    }
    expect(q('account-gmail-me@gmail.com')!.textContent).toContain('Connected · 120 messages');
    expect(q('account-google-calendar-me@work.com')!.textContent).toContain('Importing now… · 4 events');
    expect(q('account-google-drive-me@gmail.com')!.textContent).toContain(
      'While you search, what you type is also sent to Google',
    );
    // complete-uat-ws05-search-drive D6 (REV-17/18): Drive row names retained reads.
    expect(q('account-google-drive-me@gmail.com')!.textContent).toContain(
      "Ask can read a file's text when you ask about it; Brief keeps that text until the file changes or you delete it from Brief.",
    );
  });

  it('runs each app action for its own source and account, and offers no per-app Disconnect', () => {
    const a = show('google', statuses);
    // Access not granted and Reconnect needed have no per-app button: the account's Grant access to all covers them.
    expect(container.querySelector('[data-testid^="add-scope-"]')).toBeNull();
    expect(container.querySelector('[data-testid^="reconnect-"]')).toBeNull();
    click('cancel-google-calendar-me@work.com');
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('google-calendar', 'me@work.com#id');
    // Changing an app already on is in its More menu; turning one on stays a button.
    expect(q('delete-google-drive-me@gmail.com')).toBeNull();
    choose('more-google-drive-me@gmail.com', 'delete-google-drive-me@gmail.com');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'google-drive', mode: 'delete', accountId: 'me@gmail.com#id' }),
    );
    expect(container.querySelector('[data-testid^="disconnect-gmail-"]')).toBeNull();
    expect(q('account-note-gmail-me@work.com')!.textContent).toContain('Google access expired or was revoked');
  });

  it('disconnects a whole Google account from its block', () => {
    const a = show('google', statuses);
    click('disconnect-google-me@gmail.com');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: 'gmail',
        mode: 'disconnect',
        accountId: 'me@gmail.com#id',
        accountLabel: 'me@gmail.com',
      }),
    );
  });

  it('grants every service of an account in one consent, from its block', () => {
    const a = show('google', statuses);
    // me@gmail.com: Contacts not granted. me@work.com: Gmail needs a reconnect.
    expect(q('grant-google-me@gmail.com')!.textContent).toBe('Grant access to all');
    click('grant-google-me@gmail.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('google-contacts', 'me@gmail.com', true);
    click('grant-google-me@work.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('gmail', 'me@work.com', true);
  });

  it('offers no Grant access to all when every service is granted', () => {
    show('google', [
      { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', 'connected')] },
      { id: 'google-calendar', status: 'connected', accounts: [account('me@gmail.com', 'connected')] },
      { id: 'google-contacts', status: 'connected', accounts: [account('me@gmail.com', 'paused')] },
      { id: 'google-drive', status: 'connected', accounts: [account('me@gmail.com', 'available')] },
    ]);
    expect(q('grant-google-me@gmail.com')).toBeNull();
    expect(q('disconnect-google-me@gmail.com')).not.toBeNull();
  });

  it('has one Add Google account, and cancels whichever Google sign-in is waiting', () => {
    const a = show('google', [], { connectingId: 'google-calendar' });
    expect(q('add-google-account-google-drive')).toBeNull();
    click('cancel-google-calendar');
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('google-calendar');
    expect(q('cancel-gmail')).toBeNull();
  });

  it('adds a Google account from the page header', () => {
    const a = show('google', []);
    click('add-google-account');
    expect(a.onConnect).toHaveBeenLastCalledWith('gmail');
    expect(container.querySelectorAll('[data-testid^="google-account-"]')).toHaveLength(0);
  });
});

// Value: protects=a connected Gmail entry says whether sending is allowed and offers Enable sending (for that account,
// Secondary beside the page's Primary) only when it is not, without changing the entry's state or its other actions;
// fails_when=the line or action shows on an allowed, paused or other-app entry, the action asks for another account or
// becomes a second Primary, or the answer is not shown on the entry; why_new=add-gmail-compose 6.6; seam=SettingsActions
describe('Google sending', () => {
  it('focuses the owning account when a message opens shared permissions', () => {
    show(
      'google',
      [
        {
          id: 'gmail',
          status: 'connected',
          accounts: [account('other@example.com', 'connected'), account('owner@example.com', 'connected')],
        },
      ],
      {},
      'owner@example.com',
    );
    expect(document.activeElement).toBe(q('google-account-owner@example.com'));
    expect(q('google-account-owner@example.com')?.getAttribute('data-review-target')).toBe('true');
    expect(q('google-account-other@example.com')?.hasAttribute('data-review-target')).toBe(false);
  });
  const gmail = (state: Account['state'], extra: Partial<Account> = {}): ConnectorState[] => [
    { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', state, { count: 6, ...extra })] },
    { id: 'google-calendar', status: 'connected', accounts: [account('me@gmail.com', 'connected')] },
  ];

  it('shows Sending not enabled with Enable sending, which asks for that account', () => {
    const a = show('google', gmail('connected', { gmailSending: 'not-enabled' }));
    expect(q('gmail-sending-me@gmail.com')!.textContent).toBe('Sending not enabled');
    const enable = q<HTMLButtonElement>('enable-sending-gmail-me@gmail.com')!;
    expect(enable.textContent).toBe('Enable sending');
    // One Primary per region: the page's Add Google account; Enable sending is Secondary.
    expect(enable.className).toContain('brief-ui-button--secondary');
    expect([
      ...container.querySelectorAll(
        'button.brief-ui-button--compact:not(.brief-ui-button--secondary):not(.settings-ghost)',
      ),
    ]).toHaveLength(1);
    click('enable-sending-gmail-me@gmail.com');
    expect(a.onEnableGmailSending).toHaveBeenLastCalledWith('me@gmail.com#id', 'me@gmail.com');
    // The entry's state and its other actions are unchanged.
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Connected · 6 messages');
    expect(q('more-gmail-me@gmail.com')).not.toBeNull();
    expect(q('gmail-sending-me@gmail.com')!.closest('[data-testid="account-google-calendar-me@gmail.com"]')).toBeNull();
    expect(q('enable-sending-google-calendar-me@gmail.com')).toBeNull();
  });

  it('shows Sending allowed with no action', () => {
    show('google', gmail('importing', { gmailSending: 'allowed' }));
    expect(q('gmail-sending-me@gmail.com')!.textContent).toBe('Sending allowed');
    expect(q('enable-sending-gmail-me@gmail.com')).toBeNull();
    expect(q('cancel-gmail-me@gmail.com')).not.toBeNull();
  });

  it('shows nothing about sending outside the connected family or without the field', () => {
    show('google', gmail('paused', { gmailSending: 'not-enabled' }));
    expect(q('gmail-sending-me@gmail.com')).toBeNull();
    expect(q('enable-sending-gmail-me@gmail.com')).toBeNull();
    show('google', gmail('connected'));
    expect(q('gmail-sending-me@gmail.com')).toBeNull();
  });

  it('shows missing star sync with the shared account permissions and no separate star grant button', () => {
    const a = show('google', gmail('connected', { gmailSending: 'allowed', gmailStarSync: 'not-enabled' }));
    expect(q('gmail-star-sync-me@gmail.com')!.textContent).toBe('Star sync not allowed');
    expect(q('allow-star-sync-gmail-me@gmail.com')).toBeNull();
    click('grant-google-me@gmail.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('gmail', 'me@gmail.com', true);
    // Sending is reported and offered on its own; Allow star sync never stands in for it.
    expect(q('gmail-sending-me@gmail.com')!.textContent).toBe('Sending allowed');
    expect(q('enable-sending-gmail-me@gmail.com')).toBeNull();
    show('google', gmail('connected', { gmailStarSync: 'not-enabled' }), {
      gmailStarSyncNotices: { 'me@gmail.com#id': 'Star sync is not allowed for me@gmail.com.' },
    });
    expect(q('gmail-star-sync-note-me@gmail.com')!.textContent).toBe('Star sync is not allowed for me@gmail.com.');
    show('google', gmail('connected', { gmailStarSync: 'allowed' }));
    expect(q('gmail-star-sync-me@gmail.com')!.textContent).toBe('Star sync allowed');
    expect(q('allow-star-sync-gmail-me@gmail.com')).toBeNull();
    show('google', gmail('paused', { gmailStarSync: 'not-enabled' }));
    expect(q('gmail-star-sync-me@gmail.com')).toBeNull();
  });

  it('offers shared consent for an older fully granted account awaiting review', () => {
    const a = show(
      'google',
      gmail('connected', { gmailSending: 'allowed', gmailStarSync: 'allowed', googleConsentReview: true }),
    );
    click('grant-google-me@gmail.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('gmail', 'me@gmail.com', true);
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Connected · 6 messages');
  });

  it("puts Enable sending's refusal on the entry, and disables it while the page is busy", () => {
    show('google', gmail('connected', { gmailSending: 'not-enabled' }), {
      gmailSendingNotices: { 'me@gmail.com#id': 'Sending is not allowed for me@gmail.com.' },
    });
    expect(q('gmail-sending-note-me@gmail.com')!.textContent).toBe('Sending is not allowed for me@gmail.com.');
    // Allowed later (Grant access to all), the old refusal is not shown beside Sending allowed.
    show('google', gmail('connected', { gmailSending: 'allowed' }), {
      gmailSendingNotices: { 'me@gmail.com#id': 'Sending is not allowed for me@gmail.com.' },
    });
    expect(q('gmail-sending-note-me@gmail.com')).toBeNull();
    show('google', gmail('connected', { gmailSending: 'not-enabled' }), { busy: true });
    expect(q<HTMLButtonElement>('enable-sending-gmail-me@gmail.com')!.disabled).toBe(true);
  });
});

// Value: protects=each brand page's line says what Brief reads and what it writes: Google writes only the drafts the
// user writes and sends them when asked, Slack and WhatsApp send only on the user's choice, every other brand never
// writes; fails_when=the Google line drifts from the spec or a read-only brand's line drops its never-writes promise;
// why_new=add-gmail-compose 6.6 (Slack and WhatsApp sending arrived from main); seam=none
describe('Brand lines', () => {
  it('says Google writes only the Gmail drafts you write, Slack and WhatsApp send on your choice, and the rest never write', () => {
    show('google', []);
    expect(container.querySelector('.settings-dek')!.textContent).toBe(
      'Brief reads Gmail, Calendar, Contacts and Drive. It writes only the Gmail drafts you write, sends them when you ask, and stars the messages you star when Google grants permission.',
    );
    show('microsoft', []);
    expect(container.querySelector('.settings-dek')!.textContent).toBe(
      'Brief reads mail from your Microsoft accounts, personal and work or school. It flags in Outlook only the messages you star, once you allow star sync, and never moves anything.',
    );
    for (const id of ['apple', 'microsoft', 'obsidian']) {
      show(id, []);
      expect(container.querySelector('.settings-dek')!.textContent, id).toMatch(/never/);
    }
    show('whatsapp', []);
    expect(container.querySelector('.settings-dek')!.textContent).toMatch(/only when you explicitly choose/);
    show('slack', []);
    expect(container.querySelector('.settings-dek')!.textContent).toMatch(/Choose Send/);
  });
});

// Value: protects=the Microsoft page states sign-in is unavailable and offers no add action until it is built, and a
// Microsoft account's own state reads as needing the user; fails_when=the page falls through to another brand's body,
// shows an add action, repeats the line, or admin approval reads as off; why_new=add-microsoft-outlook-mail 2.2 review; seam=none
describe('Microsoft', () => {
  const unavailable: ConnectorState = {
    id: 'outlook-mail',
    status: 'not-connected',
    error: MICROSOFT_UNAVAILABLE,
    accounts: [],
  };

  it('says Microsoft sign-in is unavailable in this build, once, and offers no add action', () => {
    show('microsoft', [unavailable]);
    expect(q('settings-brand-microsoft')).not.toBeNull();
    expect(q('microsoft-unavailable')?.textContent).toBe(MICROSOFT_UNAVAILABLE);
    expect(container.textContent?.split(MICROSOFT_UNAVAILABLE).length).toBe(2);
    expect(container.querySelector('.settings-head__actions')?.childElementCount).toBe(0);
    expect([...container.querySelectorAll('button')].map((b) => b.textContent)).not.toContainEqual(
      expect.stringMatching(/^Add/),
    );
    expect(container.querySelector('[data-testid^="obsidian"]')).toBeNull();
  });

  it('names each account Personal or Work with its domain, and admin approval needs the user', () => {
    const [microsoft] = brandViews([
      {
        id: 'outlook-mail',
        status: 'connected',
        accounts: [
          account('me@outlook.com', 'connected', {
            count: 3,
            microsoft: { accountType: 'personal', tenantDomain: null },
          }),
          account('me@contoso.com', 'admin-approval-needed', {
            microsoft: { accountType: 'work', tenantDomain: 'contoso.com' },
          }),
        ],
      },
    ]).filter((b) => b.id === 'microsoft');
    expect(microsoft!.blocks.map((b) => [b.title, b.detail])).toEqual([
      ['me@outlook.com', 'Personal · signed in'],
      ['me@contoso.com', 'Work · contoso.com'],
    ]);
    expect(appStatus(microsoft!.blocks[1]!.apps[0]!)).toEqual({ kind: 'need', text: 'Needs admin approval' });
    expect(appStatus(microsoft!.blocks[0]!.apps[0]!)).toEqual({ kind: 'on', text: 'Connected · 3 messages' });
  });
});

// Value: protects=the Microsoft page's account blocks, approval actions, unavailable and blocked sign-in states and its
// add action (specs/settings-brand-accounts "The Microsoft page"); fails_when=a block, row, approval link or add action
// is missing or placeholder rows for other Microsoft apps appear; why_new=add-microsoft-outlook-mail 9.2; seam=brief()
const ms = (accounts: Account[], over: Partial<ConnectorState> = {}): ConnectorState[] => [
  {
    id: 'outlook-mail',
    status: accounts.some((a) => a.state === 'connected') ? 'connected' : 'not-connected',
    accounts,
    ...over,
  } as ConnectorState,
];
const personal = account('9188040d-6c67-4c5b-b112-36a304b66dad:me@outlook.com', 'connected', {
  label: 'me@outlook.com',
  count: 12,
  microsoft: { accountType: 'personal', tenantDomain: null },
  settingsUrl: 'https://account.live.com/consent/Manage',
});
const work = account('11111111-1111-1111-1111-111111111111:me@contoso.com', 'admin-approval-needed', {
  id: '',
  label: 'me@contoso.com',
  message: MICROSOFT_ADMIN_APPROVAL_TEXT,
  microsoft: { accountType: 'work', tenantDomain: 'contoso.com' },
});
describe('Microsoft page', () => {
  it('lists Personal and Work blocks, one Outlook Mail row each, and no other Microsoft app', () => {
    show('microsoft', ms([personal, work]));
    expect(q(`microsoft-account-${personal.key}`)!.textContent).toContain('Personal');
    expect(q(`microsoft-account-${work.key}`)!.textContent).toContain('Work · contoso.com');
    expect(container.textContent).not.toMatch(/OneDrive|OneNote|Teams|Outlook Calendar|Outlook Contacts/);
  });
  it('a row needing admin approval explains and offers Copy approval link and Try again', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const microsoftApprovalLink = vi.fn(
      async () => 'https://login.microsoftonline.com/x/v2.0/adminconsent?client_id=c',
    );
    setBriefForTests({ microsoftApprovalLink });
    const a = show('microsoft', ms([work]));
    expect(q(`account-note-outlook-mail-${work.key}`)!.textContent).toBe(MICROSOFT_ADMIN_APPROVAL_TEXT);
    await act(async () => click(`copy-approval-${work.key}`));
    expect(microsoftApprovalLink).toHaveBeenCalledWith(work.key, 'outlook-mail');
    expect(writeText).toHaveBeenCalledWith('https://login.microsoftonline.com/x/v2.0/adminconsent?client_id=c');
    click(`try-again-outlook-mail-${work.key}`);
    expect(a.onConnect).toHaveBeenCalledWith('outlook-mail', work.key);
  });
  // Value: protects=an Outlook account reports star sync and offers Allow star sync for that account only while it
  // reads mail, with its answer on that entry (complete-uat-ws03-chat-threads-stars D7); fails_when=the row is missing,
  // asks for another account, shows on an account that does not read, or the notice lands elsewhere; why_new=PR5
  it('shows Star sync not allowed with Allow star sync, which asks for that account; allowed has no action', () => {
    const notAllowed = {
      ...personal,
      microsoft: { accountType: 'personal' as const, tenantDomain: null, starSync: 'not-enabled' as const },
    };
    const a = show('microsoft', ms([notAllowed]));
    expect(q(`outlook-star-sync-${personal.key}`)!.textContent).toBe('Star sync not allowed');
    const allow = q<HTMLButtonElement>(`allow-star-sync-outlook-mail-${personal.key}`)!;
    expect(allow.textContent).toBe('Allow star sync');
    expect(allow.className).toContain('brief-ui-button--secondary');
    click(`allow-star-sync-outlook-mail-${personal.key}`);
    expect(a.onAllowOutlookStarSync).toHaveBeenLastCalledWith(personal.id, 'me@outlook.com');
    show('microsoft', ms([notAllowed]), {
      outlookStarSyncNotices: { [personal.id]: 'An administrator must approve star sync for me@outlook.com.' },
    });
    expect(q(`outlook-star-sync-note-${personal.key}`)!.textContent).toBe(
      'An administrator must approve star sync for me@outlook.com.',
    );
    show('microsoft', ms([{ ...notAllowed, microsoft: { ...notAllowed.microsoft, starSync: 'allowed' as const } }]));
    expect(q(`outlook-star-sync-${personal.key}`)!.textContent).toBe('Star sync allowed');
    expect(q(`allow-star-sync-outlook-mail-${personal.key}`)).toBeNull();
    show('microsoft', ms([{ ...notAllowed, state: 'paused' }]));
    expect(q(`outlook-star-sync-${personal.key}`)).toBeNull();
    show('microsoft', ms([personal]));
    expect(q(`outlook-star-sync-${personal.key}`)).toBeNull();
  });
  it('without a client the page says Microsoft is unavailable and offers no add', () => {
    show('microsoft', ms([], { error: MICROSOFT_UNAVAILABLE }));
    expect(container.textContent).toContain(MICROSOFT_UNAVAILABLE);
    expect(q('add-microsoft')).toBeNull();
  });
  it('a blocked sign-in shows the explanation with an organization-wide Copy approval link', async () => {
    const microsoftApprovalLink = vi.fn(
      async () => 'https://login.microsoftonline.com/organizations/v2.0/adminconsent',
    );
    setBriefForTests({ microsoftApprovalLink });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    show('microsoft', ms([], { error: MICROSOFT_SIGN_IN_ADMIN_TEXT }));
    await act(async () => click('copy-approval-sign-in'));
    expect(microsoftApprovalLink).toHaveBeenCalledWith(null, 'outlook-mail');
  });
  it("the brand tile shows Microsoft's mark, not Outlook Mail's envelope", () => {
    show('microsoft', ms([]));
    const tile = container.querySelector('.settings-tile');
    expect(tile?.querySelector('img')?.getAttribute('src')).toMatch(/microsoft\.svg$/);
    expect(tile?.querySelector('.brief-source-logo')).toBeNull();
  });
  it('Add Microsoft account uses the chosen window', () => {
    const a = show('microsoft', ms([]), { outlookBackfillDays: 180 });
    const select = q<HTMLSelectElement>('outlook-backfill-days')!;
    expect(select.value).toBe('180');
    expect([...select.options].map((o) => o.textContent)).toEqual(['3 months', '6 months', '12 months', '24 months']);
    act(() => {
      select.value = '730';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(a.setOutlookBackfillDays).toHaveBeenLastCalledWith(730);
    click('add-microsoft');
    expect(a.onConnect).toHaveBeenCalledWith('outlook-mail');
  });
});

// Value: protects=the Outlook Mail row's Gmail-parity actions and the account's Disconnect rule from the spec table
// (specs/settings-brand-accounts "The Microsoft page"), the no-client page and the access page Disconnect carries;
// fails_when=an importing account cannot be cancelled, Disconnect shows in a state the table does not allow, a build
// without a client offers sign-in actions, or Disconnect loses the account type's access page; why_new=add-microsoft-outlook-mail
// 9.2 review; seam=none
describe('Microsoft page actions', () => {
  const key = '11111111-1111-1111-1111-111111111111:me@contoso.com';
  const one = (state: Account['state'], extra: Partial<Account> = {}): Account =>
    account(key, state, {
      id: 'o2',
      label: 'me@contoso.com',
      count: 3,
      microsoft: { accountType: 'work', tenantDomain: 'contoso.com' },
      ...extra,
    });

  it('an importing account offers Cancel, which pauses that account, and Reimport in More', () => {
    const a = show('microsoft', ms([one('importing')]));
    click(`cancel-outlook-mail-${key}`);
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('outlook-mail', 'o2');
    choose(`more-outlook-mail-${key}`, `reimport-outlook-mail-${key}`);
    expect(a.onConnect).toHaveBeenLastCalledWith('outlook-mail', key);
  });

  it('offers Disconnect account… only in the states the spec table allows', () => {
    const cases: Array<[Account, boolean]> = [
      [one('connected'), true],
      [one('importing'), true],
      [one('interrupted'), true],
      [one('reconnect-needed'), true],
      [one('admin-approval-needed'), true],
      [one('admin-approval-needed', { count: 0 }), false],
      [one('admin-approval-needed', { id: '', count: 0 }), false],
      [one('scope-missing'), false],
      [one('paused'), false],
      [one('disconnected-retained'), false],
      [one('cleanup-pending'), false],
    ];
    for (const [acct, offered] of cases) {
      show('microsoft', ms([acct]));
      expect(q(`disconnect-microsoft-${key}`) !== null, `${acct.state} count ${acct.count} id ${acct.id}`).toBe(
        offered,
      );
    }
  });

  it('without a client, keeps Disconnect and Delete and offers nothing that needs a sign-in', () => {
    const a = show('microsoft', ms([one('disconnected-retained', { count: 5 })], { error: MICROSOFT_UNAVAILABLE }));
    expect(q(`connect-outlook-mail-${key}`)).toBeNull();
    choose(`more-outlook-mail-${key}`, `delete-outlook-mail-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'outlook-mail', mode: 'delete', accountId: 'o2' }),
    );
    for (const [state, testId] of [
      ['admin-approval-needed', `copy-approval-${key}`],
      ['admin-approval-needed', `try-again-outlook-mail-${key}`],
      ['reconnect-needed', `reconnect-outlook-mail-${key}`],
      ['scope-missing', `connect-outlook-mail-${key}`],
      ['connected', `more-outlook-mail-${key}`],
    ] as const) {
      show('microsoft', ms([one(state)], { error: MICROSOFT_UNAVAILABLE }));
      expect(q(testId), `${state} ${testId}`).toBeNull();
    }
    show('microsoft', ms([one('connected')], { error: MICROSOFT_UNAVAILABLE }));
    expect(q(`disconnect-microsoft-${key}`)).not.toBeNull();
    expect(q('add-microsoft')).toBeNull();
    expect(q('outlook-backfill-days')).toBeNull();
  });

  it("Disconnect carries the account's access page, else its account type's", () => {
    let a = show('microsoft', ms([one('connected', { settingsUrl: 'https://myapps.microsoft.com' })]));
    click(`disconnect-microsoft-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountId: 'o2', revokeUrl: 'https://myapps.microsoft.com' }),
    );
    a = show('microsoft', ms([one('connected')]));
    click(`disconnect-microsoft-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountId: 'o2', revokeUrl: 'https://myapps.microsoft.com' }),
    );
    a = show('microsoft', ms([one('connected', { microsoft: { accountType: 'personal', tenantDomain: null } })]));
    click(`disconnect-microsoft-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ revokeUrl: 'https://account.live.com/consent/Manage' }),
    );
  });

  it('an admin-approval row explains itself even when main sends no message', () => {
    show('microsoft', ms([one('admin-approval-needed', { id: '', count: 0 })]));
    expect(q(`account-note-outlook-mail-${key}`)!.textContent).toBe(MICROSOFT_ADMIN_APPROVAL_TEXT);
  });

  it('Link copied returns to Copy approval link after a moment, and an unmount leaves no timer', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(async () => {}) }, configurable: true });
    setBriefForTests({
      microsoftApprovalLink: vi.fn(async () => 'https://login.microsoftonline.com/x/v2.0/adminconsent'),
    });
    show('microsoft', ms([one('admin-approval-needed')]));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      await act(async () => click(`copy-approval-${key}`));
      expect(q(`copy-approval-${key}`)!.textContent).toBe('Link copied');
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(q(`copy-approval-${key}`)!.textContent).toBe('Copy approval link');
      await act(async () => click(`copy-approval-${key}`));
      expect(vi.getTimerCount()).toBe(1);
      act(() => root.render(React.createElement('div')));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Apple', () => {
  it('shows every app held by one exact Apple identity', () => {
    show('apple', [
      { id: 'apple-mail', status: 'connected', accounts: [account('same-id', 'connected', { id: 'mail-id' })] },
      { id: 'apple-calendar', status: 'connected', accounts: [account('same-id', 'connected', { id: 'calendar-id' })] },
    ]);
    expect(q('account-same-id')?.querySelectorAll('.settings-app')).toHaveLength(2);
    expect(
      q('account-same-id')!.compareDocumentPosition(q('settings-apple-permissions')!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
  const statuses: ConnectorState[] = [
    {
      id: 'apple-mail',
      status: 'connected',
      retainedAccounts: [{ id: 'm1', label: 'iCloud', count: 8, enabled: true, cleanup: null }],
    },
    { id: 'apple-notes', status: 'not-connected' },
    {
      id: 'apple-calendar',
      status: 'connected',
      accounts: [account('calendar-account:work', 'available', { label: 'Work' })],
    },
    { id: 'imessage', status: 'not-connected' },
    { id: 'apple-contacts', status: 'error', error: 'Native binding unavailable; rebuild required.' },
  ];

  it('lists the macOS permissions, every app for this Mac, then the app-accounts', () => {
    const a = show('apple', statuses);
    expect(container.querySelectorAll('[data-testid^="permission-"]')).toHaveLength(3);
    expect(q('settings-apple-mac')!.querySelectorAll('.settings-app')).toHaveLength(5);
    click('open-settings-full_disk_access');
    expect(a.onRevoke).toHaveBeenLastCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    );
    expect(q('status-note-apple-contacts')!.textContent).toBe('Native binding unavailable; rebuild required.');
  });

  it('connects an app for the whole Mac with its import window', () => {
    const a = show('apple', statuses);
    expect(q('imessage-backfill-days')).not.toBeNull();
    click('connect-imessage');
    expect(a.onConnect).toHaveBeenLastCalledWith('imessage');
  });

  it('acts on one calendar account, or one Mail account', () => {
    const a = show('apple', statuses);
    click('connect-account-calendar-account:work');
    expect(a.onConnect).toHaveBeenLastCalledWith('apple-calendar', 'calendar-account:work');
    act(() =>
      [...q('retained-account-apple-mail-m1')!.querySelectorAll('button')]
        .find((button) => button.textContent?.includes('Disconnect'))!
        .click(),
    );
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'apple-mail', mode: 'disconnect', accountId: 'm1' }),
    );
  });
});

describe('WhatsApp', () => {
  it('adds a number from the header and links a lost one again from its block', () => {
    const statuses: ConnectorState[] = [
      {
        id: 'whatsapp',
        status: 'connected',
        accounts: [account('whatsapp:+14155551234', 'link-lost', { label: '+1 415 555 1234' })],
      },
    ];
    const a = show('whatsapp', statuses);
    click('relink-whatsapp-whatsapp:+14155551234');
    expect(a.onConnect).toHaveBeenLastCalledWith('whatsapp', 'whatsapp:+14155551234');
    click('add-whatsapp-account');
    expect(a.onConnect).toHaveBeenLastCalledWith('whatsapp');
    expect(container.textContent).toContain('unofficial client');
  });
});

describe('Slack', () => {
  const key = 'slack:T1:U1',
    other = 'slack:T2:U2';
  const slackFacts = (over: Partial<NonNullable<Account['slack']>> = {}): NonNullable<Account['slack']> => ({
    pausedUntil: null,
    needsSelection: false,
    windowDays: 365,
    reclaim: null,
    signsOut: true,
    ...over,
  });
  const slackActions = (over: Partial<SettingsActions> = {}): Partial<SettingsActions> => ({
    slackBackfillDays: 365,
    setSlackBackfillDays: vi.fn(),
    setSlackPicker: vi.fn(),
    onSlackWindow: vi.fn(async () => {}),
    setSlackFreeSpace: vi.fn(),
    slackFreeing: false,
    slackNotice: null,
    ...over,
  });

  it('adds a workspace from the header, with the new-workspace window and the deletions note', () => {
    const a = show('slack', [{ id: 'slack', status: 'not-connected' }], slackActions());
    expect(container.textContent).toContain(
      'Choose Send to post text and person mentions to an existing conversation or thread',
    );
    expect(q('slack-deletions-note')!.textContent).toContain('Slack does not report deletions');
    click('add-slack-workspace');
    expect(a.onConnect).toHaveBeenLastCalledWith('slack');
  });

  it('shows a pause by Slack as a note with its end, not a failure, and keeps the other workspace importing', () => {
    show(
      'slack',
      [
        {
          id: 'slack',
          status: 'connected',
          accounts: [
            account(key, 'interrupted', {
              label: 'Acme',
              count: 40,
              message: 'Paused by Slack until 3:40 PM.',
              slack: slackFacts({ pausedUntil: 1 }),
            }),
            account(other, 'importing', { label: 'Community', count: 3, slack: slackFacts() }),
          ],
        },
      ],
      slackActions(),
    );
    expect(q(`account-slack-${key}`)!.textContent).toContain('Paused by Slack · 40 messages');
    const note = q(`account-note-slack-${key}`)!;
    expect(note.textContent).toBe('Paused by Slack until 3:40 PM.');
    expect(note.className).toBe('settings-note');
    expect(q(`account-slack-${other}`)!.textContent).toContain('Importing now…');
    expect(q(`cancel-slack-${other}`)).not.toBeNull();
    expect(q(`cancel-slack-${key}`)).toBeNull();
  });

  it('offers Sign in again on a lost session, as a failure, and runs it for that workspace', () => {
    const a = show(
      'slack',
      [
        {
          id: 'slack',
          status: 'connected',
          accounts: [
            account(key, 'reconnect-needed', {
              label: 'Acme',
              count: 40,
              message: 'Slack ended Brief’s session. Sign in again to keep importing; your messages are kept.',
              slack: slackFacts(),
            }),
          ],
        },
      ],
      slackActions(),
    );
    expect(q(`account-note-slack-${key}`)!.className).toBe('settings-failure');
    expect(q(`account-slack-${key}`)!.textContent).toContain('Slack workspace · sign-in ended');
    click(`sign-in-slack-${key}`);
    expect(a.onConnect).toHaveBeenLastCalledWith('slack', key);
  });

  it('opens the picker, changes the window, and disconnects through the keep-or-delete dialog', () => {
    const a = show(
      'slack',
      [
        {
          id: 'slack',
          status: 'connected',
          accounts: [
            account(key, 'connected', {
              label: 'Acme',
              count: 40,
              message: 'Choose which conversations to import.',
              slack: slackFacts({ needsSelection: true }),
            }),
          ],
        },
      ],
      slackActions(),
    );
    // One Primary per region (docs/DESIGN.md "Buttons"): the account's next step is Secondary; its status line says it is needed.
    expect(q(`conversations-slack-${key}`)!.classList.contains('brief-ui-button--compact')).toBe(true);
    expect(q(`conversations-slack-${key}`)!.classList.contains('brief-ui-button--secondary')).toBe(true);
    click(`conversations-slack-${key}`);
    expect(a.setSlackPicker).toHaveBeenLastCalledWith({ accountId: `${key}#id`, workspace: 'Acme' });
    const select = q<HTMLSelectElement>(`slack-window-${key}`)!;
    act(() => {
      select.value = '730';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(a.onSlackWindow).toHaveBeenLastCalledWith(`${key}#id`, 730);
    click(`disconnect-slack-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'slack', mode: 'disconnect', accountId: `${key}#id`, accountLabel: 'Acme' }),
    );
  });

  it('suggests Free up space only from 100 MB, and asks for confirmation with the size and file count', () => {
    const big = { files: 120, bytes: 350 * 1024 * 1024, suggest: true };
    const a = show(
      'slack',
      [
        {
          id: 'slack',
          status: 'connected',
          accounts: [account(key, 'connected', { label: 'Acme', count: 40, slack: slackFacts({ reclaim: big }) })],
        },
      ],
      slackActions(),
    );
    expect(q(`slack-reclaim-${key}`)!.textContent).toContain('350 MB in 120 files');
    click(`free-space-slack-${key}`);
    expect(a.setSlackFreeSpace).toHaveBeenLastCalledWith({
      accountId: `${key}#id`,
      workspace: 'Acme',
      reclaim: { files: 120, bytes: big.bytes },
    });
    show(
      'slack',
      [
        {
          id: 'slack',
          status: 'connected',
          accounts: [
            account(key, 'connected', {
              label: 'Acme',
              slack: slackFacts({ reclaim: { files: 9, bytes: 40 * 1024 * 1024, suggest: false } }),
            }),
          ],
        },
      ],
      slackActions(),
    );
    expect(q(`slack-reclaim-${key}`)).toBeNull();
  });

  it('says the session may still be listed in Slack after an unconfirmed sign-out, and deletes retained messages', () => {
    const message =
      'Slack could not be reached to sign Brief out. The session may still be listed in your Slack account until it expires or you sign it out there.';
    const a = show(
      'slack',
      [
        {
          id: 'slack',
          status: 'not-connected',
          accounts: [account(key, 'disconnected-retained', { label: 'Acme', count: 40, message, slack: slackFacts() })],
        },
      ],
      slackActions(),
    );
    expect(q(`account-note-slack-${key}`)!.textContent).toBe(message);
    expect(q(`slack-window-${key}`)).toBeNull();
    click(`delete-slack-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'slack', mode: 'delete', accountId: `${key}#id` }),
    );
  });
});

describe('Obsidian', () => {
  const vault = (over: Partial<Account> = {}): Account =>
    account('obsidian:/v', 'connected', {
      id: 'a1',
      label: 'Work Notes',
      count: 12,
      context: 'ambiguous',
      lastCheck: 1,
      ...over,
    });

  it('uses one kind control beneath the vault name', () => {
    show('obsidian', [{ id: 'obsidian', status: 'connected', accounts: [vault()] }]);
    const block = q('account-obsidian-Work Notes')!;
    const title = block.querySelector('.settings-account__title')!;
    const control = block.querySelector('[data-testid="account-kind"]');
    expect(control).not.toBeNull();
    if (!control) return;
    expect(title.compareDocumentPosition(control) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(q('obsidian-vault-context-Work Notes')).toBeNull();
    expect(block.querySelectorAll('.brief-segmented')).toHaveLength(1);
  });

  it('preselects Mixed for a new vault and sends the choice made', async () => {
    const connect = vi.fn(async () => ({ id: 'obsidian', status: 'connected' }));
    setBriefForTests({ connectConnector: connect, setObsidianVaultContext: vi.fn() });
    const onObsidian = vi.fn(async (work: () => Promise<unknown>) => {
      await work();
    });
    show('obsidian', [], { onObsidian } as unknown as Partial<SettingsActions>);
    expect(q('obsidian-context-ambiguous')!.getAttribute('aria-pressed')).toBe('true');
    await act(async () => q<HTMLButtonElement>('add-obsidian-vault')!.click());
    expect(connect).toHaveBeenLastCalledWith('obsidian', { context: 'ambiguous' });
    click('obsidian-context-work');
    await act(async () => q<HTMLButtonElement>('add-obsidian-vault')!.click());
    expect(connect).toHaveBeenLastCalledWith('obsidian', { context: 'work' });
  });

  it('shows why nothing connected', () => {
    show('obsidian', [], { obsidianNotice: 'That folder is not an Obsidian vault.' } as Partial<SettingsActions>);
    expect(q('obsidian-notice')!.getAttribute('role')).toBe('alert');
  });

  it('shows a vault with its state and context, and changes the context', async () => {
    const setContext = vi.fn(async () => ({ id: 'obsidian', status: 'connected' }));
    const accountMode = vi.fn(async () => ({ mode: 'all', kinds: [{ accountId: 'a1', kind: 'work', chosen: true }] }));
    setBriefForTests({ connectConnector: vi.fn(), setObsidianVaultContext: setContext, accountMode });
    show('obsidian', [{ id: 'obsidian', status: 'connected', accounts: [vault()] }]);
    expect(q('account-obsidian-Work Notes')!.textContent).toContain('Connected · 12 notes');
    const group = q('account-obsidian-Work Notes')!.querySelector('[data-testid="account-kind"]')!;
    await act(async () => [...group.querySelectorAll('button')].find((b) => b.textContent === 'Work')!.click());
    expect(setContext).toHaveBeenCalledWith('a1', 'work');
    expect(accountMode).toHaveBeenCalledOnce();
  });

  it('offers System Settings when macOS refuses the folder', () => {
    const url = 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles';
    const a = show('obsidian', [
      {
        id: 'obsidian',
        status: 'connected',
        accounts: [
          vault({
            state: 'permission-denied',
            message: 'macOS is not letting Brief read this vault.',
            settingsUrl: url,
          }),
        ],
      },
    ]);
    click('open-settings-obsidian-Work Notes');
    expect(a.onRevoke).toHaveBeenCalledWith(url);
    expect(q('account-note-obsidian-Work Notes')!.textContent).toContain('macOS is not letting Brief read this vault.');
  });

  it("deletes a disconnected vault's notes through the keep-or-delete dialog", () => {
    const a = show('obsidian', [
      { id: 'obsidian', status: 'not-connected', accounts: [vault({ state: 'disconnected-retained' })] },
    ]);
    click('delete-obsidian-Work Notes');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'obsidian', mode: 'delete', accountId: 'a1' }),
    );
  });
});

describe('App rows', () => {
  const check = (accountId: string, extra: Record<string, unknown> = {}) => ({
    accountId,
    source: 'gmail',
    label: 'me@gmail.com',
    enabled: true,
    status: 'idle',
    lastAttemptAt: Date.now(),
    lastSuccessAt: Date.now(),
    nextEligibleAt: null,
    errorCode: null,
    filePending: 0,
    fileFailed: 0,
    projectionPending: 0,
    projectionFailed: 0,
    ...extra,
  });
  const gmail = [
    { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', 'connected', { count: 6 })] },
  ] as ConnectorState[];

  it('puts the last check in the status mark, and only what still waits on the line beneath', () => {
    show('google', gmail, { syncStatuses: [check('me@gmail.com#id', { projectionPending: 4 })] as never });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Connected · 6 messages · checked just now');
    expect(q('freshness-me@gmail.com#id')!.textContent).toBe('Search update: 4 pending');
    show('google', gmail, { syncStatuses: [check('me@gmail.com#id')] as never });
    expect(q('freshness-me@gmail.com#id')).toBeNull();
  });

  // Value: protects=an importing app row shows its import entry and status line, a routine check stays one line, a caught-up row folds with "back to", and Cancel follows the row's state (show-import-progress D8); fails_when=the entry opens on a check, is missing while importing, or the actions change; why_new=new entry; seam=none
  const progress = (over: Record<string, unknown> = {}) => ({
    step: 'reading',
    read: { noun: 'messages', count: 40 },
    failed: false,
    readingDone: false,
    quietForMs: 2_000,
    windowStartMs: null,
    reach: 'none',
    ...over,
  });
  const importingGmail = [
    { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', 'importing', { count: 6 })] },
  ] as ConnectorState[];

  it('an importing Gmail row shows its entry and status line', () => {
    show('google', importingGmail, {
      syncStatuses: [check('me@gmail.com#id', { status: 'checking', progress: progress() })] as never,
    });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe(
      'Importing · 40 messages so far · checked just now',
    );
    const entry = q('account-gmail-me@gmail.com-import')!;
    expect([...entry.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Signed in',
      'Reading messages',
      'Preparing search',
    ]);
    expect(q('cancel-gmail-me@gmail.com')).not.toBeNull();
  });

  it('a routine check shows one line and no entry', () => {
    show('google', gmail, { syncStatuses: [check('me@gmail.com#id', { status: 'checking' })] as never });
    expect(q('account-gmail-me@gmail.com-import')).toBeNull();
  });

  it('a stale status read hides the entry rather than show it as current', () => {
    show('google', importingGmail, {
      syncStale: true,
      syncStatuses: [check('me@gmail.com#id', { progress: progress() })] as never,
    });
    expect(q('account-gmail-me@gmail.com-import')).toBeNull();
  });

  it('a caught-up row folds to Connected with back to', () => {
    show('google', gmail, {
      syncStatuses: [check('me@gmail.com#id', { oldestInWindow: new Date(2025, 9, 28, 12).getTime() })] as never,
    });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe(
      'Connected · 6 messages · back to Oct 28, 2025 · checked just now',
    );
  });

  it('a waiting Apple app keeps Cancel', () => {
    show('apple', [{ id: 'apple-notes', status: 'not-connected' }] as ConnectorState[], {
      connectingId: 'apple-notes',
      syncStatuses: [
        { ...check('notes-store', { status: 'queued', waitingBehind: 'apple-mail' }), source: 'apple-notes' },
      ] as never,
    });
    expect(q('connector-apple-notes-status')!.textContent).toMatch(/^Waiting · starts after Mail/);
    expect(q('cancel-apple-notes')).not.toBeNull();
  });

  it("each Apple Mail account shows its own import, never another account's", () => {
    const mail = {
      id: 'apple-mail',
      status: 'connected',
      retainedAccounts: [
        { id: 'm1', label: 'iCloud', count: 5, enabled: true, cleanup: null },
        { id: 'm2', label: 'Work', count: 9, enabled: true, cleanup: null },
      ],
    } as ConnectorState;
    show('apple', [mail], {
      syncStatuses: [
        { ...check('m1', { progress: progress({ read: { noun: 'messages', count: 70 } }) }), source: 'apple-mail' },
        { ...check('m2', { progress: progress({ read: { noun: 'messages', count: 300 } }) }), source: 'apple-mail' },
      ] as never,
    });
    const block = (id: string) => q(`retained-account-apple-mail-${id}`)!;
    expect(block('m1').textContent).toContain('Importing · 70 messages so far');
    expect(block('m2').textContent).toContain('Importing · 300 messages so far');
    expect(block('m1').textContent).not.toContain('300');
    expect(block('m1').querySelector('.settings-import')).not.toBeNull();
  });

  it('one Apple Mail account shows its import once, in its own block, not again on This Mac', () => {
    const mail = {
      id: 'apple-mail',
      status: 'connected',
      retainedAccounts: [{ id: 'm1', label: 'iCloud', count: 5, enabled: true, cleanup: null }],
    } as ConnectorState;
    show('apple', [mail], {
      syncStatuses: [
        { ...check('m1', { progress: progress({ read: { noun: 'messages', count: 70 } }) }), source: 'apple-mail' },
      ] as never,
    });
    expect(container.querySelectorAll('.settings-import')).toHaveLength(1);
    expect(q('retained-account-apple-mail-m1')!.querySelector('.settings-import')).not.toBeNull();
  });

  it('Preparing search offers no Cancel', () => {
    show('google', gmail, {
      syncStatuses: [
        check('me@gmail.com#id', {
          projectionPending: 2,
          progress: progress({ step: 'preparing-search', readingDone: true }),
        }),
      ] as never,
    });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toMatch(/^Preparing search · 40 messages/);
    expect(q('account-gmail-me@gmail.com-import')).not.toBeNull();
    expect(q('cancel-gmail-me@gmail.com')).toBeNull();
  });

  it('keeps Reimport of an app already on in its More menu, and Disconnect for an Apple app', () => {
    const a = show('google', gmail);
    expect(q('reimport-gmail-me@gmail.com')).toBeNull();
    expect(q('more-gmail-me@gmail.com')!.getAttribute('aria-label')).toBe('More actions for Gmail, me@gmail.com');
    choose('more-gmail-me@gmail.com', 'reimport-gmail-me@gmail.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('gmail', 'me@gmail.com');
    const b = show('apple', [{ id: 'imessage', status: 'connected' }] as ConnectorState[]);
    expect(q('disconnect-imessage')).toBeNull();
    choose('more-imessage', 'disconnect-imessage');
    expect(b.onDisconnect).toHaveBeenLastCalledWith('imessage');
  });

  it('keeps Reimport a button for an account that is off, with its deletion in More', () => {
    show('google', [
      {
        id: 'gmail',
        status: 'not-connected',
        accounts: [account('old@gmail.com', 'disconnected-retained', { count: 3 })],
      },
    ] as ConnectorState[]);
    expect(q('reimport-gmail-old@gmail.com')!.textContent).toBe('Reimport');
    expect(q('delete-gmail-old@gmail.com')).toBeNull();
    expect(q('more-gmail-old@gmail.com')).not.toBeNull();
  });
});
