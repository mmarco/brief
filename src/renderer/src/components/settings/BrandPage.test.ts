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
import type { SettingsActions } from '../../lib/useSettingsActions';
import { setBriefForTests } from '../../lib/brief.js';
import { SOURCE_DESCRIPTORS, type SourceKind } from '../../../../shared/web/sourceDescriptors';
import {
  BROWSER_SOURCE_PROVIDER,
  browserConnectWhatToKnow,
  type BrowserProvider,
  type BrowserSignInOutcome,
  type BrowserSignInProgress,
} from '../../../../shared/web/browserSession';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement, root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  // No sign-in runs: the connect blocks read an empty progress from main.
  setBriefForTests({ browserSignInProgress: async () => [] });
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setBriefForTests(null);
  vi.restoreAllMocks();
});

const prefs = {
  permissions: { full_disk_access: 'granted', automation: 'unprompted' },
} as Preferences;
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
    onCheckBrowserAccount: vi.fn(async () => {}),
    checkingAccount: null,
    signedInChoices: [],
    signedInBusy: false,
    onConnectSignedIn: vi.fn(async () => {}),
    onDismissSignedIn: vi.fn(),
    setRetention: vi.fn(),
    onObsidian: vi.fn(async () => {}),
    // The real request and clipboard write, so a test sees what reaches brief() and the clipboard.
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
/** Shows a brand page while main reports `progress`, and lets the connect block read it. */
async function showWith(
  id: string,
  statuses: ConnectorState[],
  progress: BrowserSignInProgress[],
  over: Partial<SettingsActions> = {},
): Promise<SettingsActions> {
  setBriefForTests({ browserSignInProgress: async () => progress });
  const a = show(id, statuses, over);
  // A page that stays mounted reads the progress again when the window gets focus.
  await act(async () => window.dispatchEvent(new Event('focus')));
  return a;
}
/** The progress of 1 Connect of `provider`, started from `source`. */
const signIn = (
  provider: BrowserProvider,
  source: string,
  phase: BrowserSignInProgress['phase'],
  outcome?: BrowserSignInOutcome,
): BrowserSignInProgress => ({
  provider,
  source,
  mode: 'connect',
  accountKey: null,
  phase,
  results: outcome ? [{ accountKey: null, label: null, outcome }] : null,
});
/** True when `later` follows `first` in the page. */
const follows = (first: Element, later: Element): boolean =>
  (first.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
const q = <T extends Element = HTMLElement>(id: string): T | null =>
  container.querySelector<T>(`[data-testid="${id}"]`);
const click = (id: string): void => act(() => q<HTMLButtonElement>(id)!.click());

it('starts multiple provider accounts expanded and keeps their count and urgent state when collapsed', () => {
  const statuses: ConnectorState[] = [
    {
      id: 'outlook-mail',
      status: 'connected',
      accounts: [
        { id: 'one', key: 'one@example.com', label: 'One', count: 2, state: 'connected' },
        { id: 'two', key: 'two@example.com', label: 'Two', count: 3, state: 'sign-in-needed' },
      ],
    },
  ];
  show('microsoft', statuses);
  const toggle = q<HTMLButtonElement>('settings-page-accounts-microsoft-toggle')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(q('microsoft-account-two@example.com')).not.toBeNull();
  click('settings-page-accounts-microsoft-toggle');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(q('microsoft-account-two@example.com')).toBeNull();
  expect(toggle.textContent).toContain('2 accounts');
  expect(toggle.textContent).toContain('Sign-in needed');
  expect(document.getElementById(toggle.getAttribute('aria-controls')!)).not.toBeNull();
});

it('keeps a sync-reported lost sign-in in the collapsed provider summary', () => {
  const statuses: ConnectorState[] = [
    {
      id: 'outlook-mail',
      status: 'connected',
      accounts: [
        account('first@example.com', 'connected', { id: 'first' }),
        account('second@example.com', 'connected', { id: 'second' }),
      ],
    },
  ];
  show('microsoft', statuses, {
    syncStatuses: [
      {
        accountId: 'second',
        source: 'outlook-mail',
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
      },
    ],
  });
  click('settings-page-accounts-microsoft-toggle');
  expect(q('settings-page-accounts-microsoft-toggle')?.textContent).toContain('Sign-in needed');
});

it('collapses an Apple account and Messages while keeping Connect and This Mac visible', () => {
  show('apple', [
    {
      id: 'apple-mail',
      status: 'connected',
      accounts: [account('me@icloud.com', 'connected', { label: 'iCloud Mail' })],
    },
    {
      id: 'imessage',
      status: 'connected',
      retainedAccounts: [{ id: 'messages', label: 'Messages on this Mac', count: 3, enabled: true, cleanup: null }],
    },
  ]);
  const toggle = q<HTMLButtonElement>('settings-page-accounts-apple-toggle')!;
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(q('account-me@icloud.com')).not.toBeNull();
  expect(q('retained-account-imessage-messages')).not.toBeNull();
  click('settings-page-accounts-apple-toggle');
  expect(q('account-me@icloud.com')).toBeNull();
  expect(q('retained-account-imessage-messages')).toBeNull();
  expect(q('connect-block-apple')).not.toBeNull();
  expect(q('settings-apple-mac')).not.toBeNull();
  expect(toggle.textContent).toContain('2 accounts');
});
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
  ] as const;
  // The connect block holds the first import window of a brand that signs in through the browser (D6).
  const windows = [
    ['microsoft', 'outlook-mail', 'outlook-backfill-days', 'outlookBackfillDays', 'setOutlookBackfillDays'],
    ['google', 'gmail', 'gmail-backfill-days', 'gmailBackfillDays', 'setGmailBackfillDays'],
    ['apple', 'apple-mail', 'apple-mail-backfill-days', 'mailBackfillDays', 'setMailBackfillDays'],
    ['whatsapp', 'whatsapp', 'whatsapp-backfill-days', 'whatsappBackfillDays', 'setWhatsappBackfillDays'],
    ['slack', 'slack', 'slack-backfill-days', 'slackBackfillDays', 'setSlackBackfillDays'],
  ] as const;

  it.each(windows)(
    '%s keeps the %s window in its connect block, with its numeric callback',
    (brand, source, id, value, setter) => {
      const change = vi.fn();
      const statuses = [{ id: source, status: 'not-connected' }] as ConnectorState[];
      const overrides = { [value]: 90, [setter]: change };
      const a = show(brand, statuses, overrides);
      const group = q(id)!;
      expect(group.closest('[data-testid^="connect-block-"]')).not.toBeNull();
      expect(group.getAttribute('aria-label')).toBe('First import reaches back');
      expect([...group.querySelectorAll('button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual(
        [
          ['3 mo', 'true'],
          ['6 mo', 'false'],
          ['12 mo', 'false'],
          ['24 mo', 'false'],
        ],
      );
      click(`${id}-730`);
      expect(change).toHaveBeenCalledTimes(1);
      expect(change).toHaveBeenCalledWith(730);
      expect(a.onConnect).not.toHaveBeenCalled();
      for (const lock of [{ busy: true }, { statusAvailability: 'unavailable' as const }]) {
        show(brand, statuses, { ...overrides, ...lock });
        expect(q<HTMLButtonElement>(`${id}-730`)!.disabled).toBe(true);
      }
    },
  );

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
      ['90', '3 mo'],
      ['180', '6 mo'],
      ['365', '12 mo'],
      ['730', '24 mo'],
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
            label: 'Acme',
            slack: { pausedUntil: null, needsSelection: false, windowDays: 180, reclaim: null },
          }),
          account('slack:T2:U2', 'connected', {
            label: 'Community',
            slack: { pausedUntil: null, needsSelection: false, windowDays: 365, reclaim: null },
          }),
        ],
      },
    ] as ConnectorState[];
    const over = { slackBackfillDays: 90, setSlackBackfillDays, onSlackWindow };
    show('slack', statuses, over);
    const first = q('slack-window-slack:T1:U1')!;
    const second = q('slack-window-slack:T2:U2')!;
    expect([first.getAttribute('role'), second.getAttribute('role')]).toEqual(['group', 'group']);
    expect(first.getAttribute('aria-label')).toBe('Import window for Acme');
    expect(second.getAttribute('aria-label')).toBe('Import window for Community');
    expect(q('slack-window-slack:T1:U1-180')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('slack-window-slack:T2:U2-365')!.getAttribute('aria-pressed')).toBe('true');
    expect(q('slack-backfill-days-90')!.getAttribute('aria-pressed')).toBe('true');
    const firstChoice = q<HTMLButtonElement>('slack-window-slack:T1:U1-180')!;
    firstChoice.focus();
    show('slack', statuses, over);
    expect(q('slack-window-slack:T1:U1')).toBe(first);
    expect(document.activeElement).toBe(firstChoice);
    expect(onSlackWindow).not.toHaveBeenCalled();
    click('slack-window-slack:T1:U1-730');
    expect(onSlackWindow).toHaveBeenCalledTimes(1);
    expect(onSlackWindow).toHaveBeenCalledWith('slack:T1:U1#id', 730);
    expect(q('slack-window-slack:T2:U2-365')!.getAttribute('aria-pressed')).toBe('true');
    expect(setSlackBackfillDays).not.toHaveBeenCalled();
    for (const lock of [{ busy: true }, { statusAvailability: 'unavailable' as const }, { retentionPending: true }]) {
      show('slack', statuses, { ...over, ...lock });
      expect(q<HTMLButtonElement>('slack-window-slack:T1:U1-730')!.disabled).toBe(true);
      expect(q<HTMLButtonElement>('slack-window-slack:T2:U2-730')!.disabled).toBe(true);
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
      { id: 'gmail', status: 'not-connected', accounts: [account('new@example.com', 'available', { id: '' })] },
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
    { id: 'google-contacts', status: 'connected', accounts: [account('me@gmail.com', 'available', { id: '' })] },
    {
      id: 'google-drive',
      status: 'not-connected',
      accounts: [account('me@gmail.com', 'disconnected-retained', { count: 12 })],
    },
  ];

  it('keeps View imported data with the account, and the connect block after the account blocks', () => {
    show('google', statuses);
    const block = q('google-account-me@gmail.com')!;
    const link = q<HTMLAnchorElement>('google-account-me@gmail.com-content')!;
    expect(block.contains(link)).toBe(true);
    expect(link.textContent).toBe('View imported data');
    expect(link.getAttribute('href')).toContain('scopeAccount=key%3Ame%40gmail.com');
    expect(follows(q('google-account-me@work.com')!, q('connect-block-google')!)).toBe(true);
    expect(q('connect-block-google')!.contains(q('add-google-account'))).toBe(true);
  });

  // Value: protects=the Google page has 1 connect block and 1 account block for each account with its 4 app rows
  // (CSCS 5.2, SBA "Each account shows its connection and what Brief holds"); fails_when=the Drive disclosure hides,
  // the facts are printed, or the status line and the app rows mix; why_new=clarify-source-connection-settings 5.2;
  // seam=none
  it('shows 1 connect block that names the 4 apps and the Drive disclosure, and prints no fact', () => {
    show('google', statuses);
    expect(container.querySelectorAll('[data-testid^="connect-block-google"]')).toHaveLength(1);
    expect(q('connect-block-google')!.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Connect another account.',
    );
    expect(q('connect-block-drive')).not.toBeNull();
    for (const fact of browserConnectWhatToKnow('google')) expect(container.textContent).not.toContain(fact);
    expect(q('browser-sign-in-notice-google')).toBeNull();
    expect(q('settings-google-new')).toBeNull();
  });

  it('shows the connection on the status line and what Brief holds on each of the 4 app rows', () => {
    show('google', statuses);
    expect(q('google-account-me@gmail.com')!.classList.contains('account-block')).toBe(true);
    expect(q('google-account-me@gmail.com-status')!.textContent).toBe('Connected.');
    expect(
      [...q('google-account-me@gmail.com-apps')!.querySelectorAll('.settings-app__name')].map((n) => n.textContent),
    ).toEqual(['Gmail', 'Calendar', 'Contacts', 'Drive']);
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('120 messages');
    expect(q('account-google-drive-me@gmail.com-status')!.textContent).toBe('12 files kept');
    // Disconnect Drive stays the Drive row's own action.
    show('google', [
      { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', 'connected', { count: 3 })] },
      { id: 'google-drive', status: 'connected', accounts: [account('me@gmail.com', 'connected', { count: 2 })] },
    ]);
    expect(q('disconnect-google-drive-me@gmail.com')!.textContent).toBe('Disconnect Drive');
    expect(q('google-account-me@gmail.com-apps')!.contains(q('disconnect-google-drive-me@gmail.com'))).toBe(true);
    expect(q('disconnect-google-me@gmail.com')!.textContent).toBe('Disconnect…');
  });

  it('shows each Google account once, with an app row for each Google source', () => {
    show('google', statuses);
    for (const key of ['me@gmail.com', 'me@work.com']) {
      const block = q(`google-account-${key}`)!;
      expect(block.querySelectorAll('.settings-app')).toHaveLength(4);
    }
    expect(q('account-gmail-me@gmail.com')!.textContent).toContain('120 messages');
    expect(q('account-google-calendar-me@work.com-status')!.textContent).toBe('Importing');
    expect(q('account-google-calendar-me@work.com-detail')!.textContent).toContain('4 events so far');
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
    // Reconnect needed has no per-app button: Sign in again is on the account's status line.
    expect(container.querySelector('[data-testid^="add-scope-"]')).toBeNull();
    expect(container.querySelectorAll('[data-testid^="reconnect-"]')).toHaveLength(1);
    expect(q('google-account-me@work.com-status')!.contains(q('reconnect-google-me@work.com'))).toBe(true);
    click('cancel-google-calendar-me@work.com');
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('google-calendar', 'me@work.com#id');
    // Changing an app already on is in its More menu; turning one on stays a button.
    expect(q('delete-google-drive-me@gmail.com')).toBeNull();
    choose('more-google-drive-me@gmail.com', 'delete-google-drive-me@gmail.com');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'google-drive', mode: 'delete', accountId: 'me@gmail.com#id' }),
    );
    expect(container.querySelector('[data-testid^="disconnect-gmail-"]')).toBeNull();
    expect(q('account-note-gmail-me@work.com')).toBeNull();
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

  it('offers no Google grant: a browser sign-in gives every app of the account', () => {
    show('google', [
      { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', 'connected')] },
      { id: 'google-calendar', status: 'connected', accounts: [account('me@gmail.com', 'connected')] },
      { id: 'google-contacts', status: 'connected', accounts: [account('me@gmail.com', 'paused')] },
      { id: 'google-drive', status: 'connected', accounts: [account('me@gmail.com', 'available')] },
    ]);
    expect(container.querySelector('[data-testid^="grant-google-"]')).toBeNull();
    expect(container.textContent).not.toContain('Grant access to all');
    expect(q('disconnect-google-me@gmail.com')).not.toBeNull();
  });

  it('has one Connect, and cancels the Google sign-in that main reports as opening', async () => {
    const a = await showWith('google', [], [signIn('google', 'google-calendar', 'opening')]);
    expect(q('add-google-account')).toBeNull();
    expect(q('connect-block-google')!.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Opening Chrome. Imports pause until the window closes.',
    );
    click('cancel-google-calendar');
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('google-calendar');
    expect(q('cancel-gmail')).toBeNull();
  });

  it('adds a Google account from the connect block', () => {
    const a = show('google', []);
    click('add-google-account');
    expect(a.onConnect).toHaveBeenLastCalledWith('gmail');
    expect(container.querySelectorAll('[data-testid^="google-account-"]')).toHaveLength(0);
  });
});

describe('Google account review', () => {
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
});

// Value: protects=each brand page's line says what Brief reads and what it writes: Google writes only the drafts the
// user writes and sends them when asked, Slack and WhatsApp send only on the user's choice, every other brand never
// writes; fails_when=the Google line drifts from the spec or a read-only brand's line drops its never-writes promise;
// why_new=add-gmail-compose 6.6 (Slack and WhatsApp sending arrived from main); seam=none
describe('Brand lines', () => {
  it('says Google writes only the Gmail drafts you write, Slack and WhatsApp send on your choice, and the rest never write', () => {
    show('google', []);
    expect(container.querySelector('.settings-dek')!.textContent).toBe(
      'Brief reads Gmail, Calendar, Contacts and Drive. It writes only the Gmail drafts you write, sends them when you ask, and stars in Gmail the messages you star.',
    );
    // Review F13: the Microsoft line names drafts, sending and flags.
    show('microsoft', []);
    expect(container.querySelector('.settings-dek')!.textContent).toBe(
      'Brief reads mail from your Microsoft accounts, personal and work or school. It writes only the Outlook drafts you write, sends them when you ask, and flags in Outlook the messages you star.',
    );
    for (const id of ['apple', 'obsidian']) {
      show(id, []);
      expect(container.querySelector('.settings-dek')!.textContent, id).toMatch(/never/);
    }
    // WhatsApp sends messages, files and reactions; Brief creates no group on the browser path.
    show('whatsapp', []);
    expect(container.querySelector('.settings-dek')!.textContent).toBe(
      'Brief links 1 number as a WhatsApp linked device. It reads direct and group chats, and sends messages, files and reactions only when you explicitly choose those actions in Chat.',
    );
    show('slack', []);
    expect(container.querySelector('.settings-dek')!.textContent).toBe(
      'Brief signs in to each workspace as you and reads the DMs, group DMs and channels you choose, at a modest pace. Choose Send to post text and person mentions to an existing conversation or thread, or choose a reaction to add it. An import never reacts.',
    );
  });
});

// Value: protects=a Microsoft account's block names Personal or Work with its domain, and a signed-in account with no
// Outlook import reads as off; fails_when=the page falls through to another brand's body or the type line drifts;
// why_new=add-microsoft-outlook-mail 2.2 review; seam=none
describe('Microsoft', () => {
  it('names each account Personal or Work with its domain', () => {
    const [microsoft] = brandViews([
      {
        id: 'outlook-mail',
        status: 'connected',
        accounts: [
          account('me@outlook.com', 'connected', {
            count: 3,
            microsoft: { accountType: 'personal', tenantDomain: null },
          }),
          account('me@contoso.com', 'available', {
            microsoft: { accountType: 'work', tenantDomain: 'contoso.com' },
          }),
        ],
      },
    ]).filter((b) => b.id === 'microsoft');
    expect(microsoft!.blocks.map((b) => [b.title, b.detail])).toEqual([
      ['me@outlook.com', 'Personal'],
      ['me@contoso.com', 'Work · contoso.com'],
    ]);
    expect(appStatus(microsoft!.blocks[1]!.apps[0]!)).toEqual({ kind: 'off', text: 'Signed in, not imported' });
    expect(appStatus(microsoft!.blocks[0]!.apps[0]!)).toEqual({ kind: 'on', text: 'Connected · 3 messages' });
  });
});

// Value: protects=the Microsoft page's account blocks and its add action (specs/settings-brand-accounts "The Microsoft
// page"); fails_when=a block, row or add action is missing or placeholder rows for other Microsoft apps appear;
// why_new=add-microsoft-outlook-mail 9.2; seam=brief()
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
});
const work = account('11111111-1111-1111-1111-111111111111:me@contoso.com', 'available', {
  id: '',
  label: 'me@contoso.com',
  microsoft: { accountType: 'work', tenantDomain: 'contoso.com' },
});
describe('Microsoft page', () => {
  it('lists Personal and Work blocks, one Outlook Mail row each, and no other Microsoft app', () => {
    show('microsoft', ms([personal, work]));
    expect(q(`microsoft-account-${personal.key}`)!.textContent).toContain('Personal');
    expect(q(`microsoft-account-${work.key}`)!.textContent).toContain('Work · contoso.com');
    expect(container.textContent).not.toMatch(/OneDrive|OneNote|Teams|Outlook Calendar|Outlook Contacts/);
  });
  it('a signed-in account with no Outlook import offers Connect', () => {
    const a = show('microsoft', ms([work]));
    click(`connect-outlook-mail-${work.key}`);
    expect(a.onConnect).toHaveBeenCalledWith('outlook-mail', work.key);
    expect(container.textContent).not.toContain('Allow star sync');
  });
  it("the brand tile shows Microsoft's mark, not Outlook Mail's envelope", () => {
    show('microsoft', ms([]));
    const tile = container.querySelector('.settings-tile');
    expect(tile?.querySelector('img')?.getAttribute('src')).toMatch(/microsoft\.svg$/);
    expect(tile?.querySelector('.brief-source-logo')).toBeNull();
  });
  it('Connect in the connect block uses the chosen window', () => {
    const a = show('microsoft', ms([]), { outlookBackfillDays: 180 });
    const window = q('outlook-backfill-days')!;
    expect(window.closest('[data-testid="connect-block-microsoft"]')).not.toBeNull();
    expect([...window.querySelectorAll('button')].map((o) => o.textContent)).toEqual([
      '3 mo',
      '6 mo',
      '12 mo',
      '24 mo',
    ]);
    expect(q('outlook-backfill-days-180')!.getAttribute('aria-pressed')).toBe('true');
    click('outlook-backfill-days-730');
    expect(a.setOutlookBackfillDays).toHaveBeenLastCalledWith(730);
    click('add-microsoft');
    expect(a.onConnect).toHaveBeenCalledWith('outlook-mail');
  });
});

// Value: protects=the Microsoft page uses the connect block and 1 account block for each account (CSCS 5.1, SBA "The
// Microsoft page"); fails_when=the phase of main is not shown, the facts are printed, or an account has no status line;
// why_new=clarify-source-connection-settings 5.1; seam=brief().browserSignInProgress
describe('Microsoft connect and account blocks', () => {
  it('shows the connect block after the account blocks, in the phase that main reports', async () => {
    const a = await showWith('microsoft', ms([personal]), [signIn('microsoft', 'outlook-mail', 'open')]);
    const block = q('connect-block-microsoft')!;
    expect(follows(q(`microsoft-account-${personal.key}`)!, block)).toBe(true);
    expect(block.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Sign in to Microsoft in Chrome, then close the window.',
    );
    click('cancel-outlook-mail');
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('outlook-mail');
    const b = await showWith('microsoft', ms([]), [signIn('microsoft', 'outlook-mail', 'done', 'nobody-signed-in')]);
    expect(q('connect-block-microsoft')!.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Not connected. No Microsoft account was signed in when the window closed.',
    );
    expect(q('add-microsoft')!.textContent).toBe('Try again');
    click('add-microsoft');
    expect(b.onConnect).toHaveBeenLastCalledWith('outlook-mail');
  });

  // Value: protects=an old result does not show on a later visit, and a result of a sign-in that ran during the visit
  // stays (review F2); fails_when=the page shows a result from before it opened; why_new=CSCS review F2;
  // seam=brief().browserSignInProgress and its event
  it('shows a result only for a sign-in that ran while the page was open', async () => {
    let emit: ((list: readonly BrowserSignInProgress[]) => void) | undefined;
    const old = signIn('microsoft', 'outlook-mail', 'done', 'browser-missing');
    setBriefForTests({
      browserSignInProgress: async () => [old],
      onBrowserSignInProgress: (cb: (list: readonly BrowserSignInProgress[]) => void) => ((emit = cb), () => undefined),
    });
    await act(async () => void show('microsoft', ms([])));
    await act(async () => window.dispatchEvent(new Event('focus')));
    const state = () => q('connect-block-microsoft')!.querySelector('[data-testid="connect-block-state"]')!.textContent;
    expect(state()).toBe('Not connected.');
    await act(async () => {
      emit?.([signIn('microsoft', 'outlook-mail', 'opening')]);
      emit?.([signIn('microsoft', 'outlook-mail', 'done', 'nobody-signed-in')]);
    });
    expect(state()).toBe('Not connected. No Microsoft account was signed in when the window closed.');
  });

  // Value: protects=a deleting account offers no Connect, and a paused account says so with its 1 Connect (review F3,
  // F12); fails_when=the status line offers Connect while Brief deletes, or says Connected for a paused account;
  // why_new=CSCS review F3 and F12; seam=none
  it('says Deleting imported data with no action, and Paused with 1 Connect', () => {
    const deleting = account('d1:me@gone.com', 'cleanup-pending', { label: 'me@gone.com', count: 4 });
    show('microsoft', ms([deleting]));
    expect(q(`microsoft-account-${deleting.key}-status`)!.textContent).toBe('Deleting imported data.');
    expect(q(`microsoft-account-${deleting.key}-status`)!.querySelector('button')).toBeNull();
    expect(container.querySelector(`[data-testid="connect-outlook-mail-${deleting.key}"]`)).toBeNull();
    const paused = account('p1:me@paused.com', 'paused', { label: 'me@paused.com', count: 4 });
    const a = show('microsoft', ms([paused]));
    expect(q(`microsoft-account-${paused.key}-status`)!.textContent).toBe('Paused.Connect');
    expect(container.querySelectorAll(`[data-testid="connect-outlook-mail-${paused.key}"]`)).toHaveLength(1);
    click(`connect-outlook-mail-${paused.key}`);
    expect(a.onConnect).toHaveBeenLastCalledWith('outlook-mail', paused.key);
  });

  it('prints no fact sentence: the facts are behind What to know', () => {
    show('microsoft', ms([personal]));
    for (const fact of browserConnectWhatToKnow('microsoft')) expect(container.textContent).not.toContain(fact);
    expect(q('browser-sign-in-notice-microsoft')).toBeNull();
    expect(q('settings-microsoft-new')).toBeNull();
    expect(q('connect-block-what-to-know')).not.toBeNull();
  });

  it('shows each account in an account block: its status line, its actions and its Outlook Mail row', () => {
    const lost = account('a1:me@lost.com', 'sign-in-needed', { id: 'o3', label: 'me@lost.com', count: 2 });
    const a = show('microsoft', ms([personal, lost]), {
      syncStatuses: [
        {
          accountId: personal.id,
          source: 'outlook-mail',
          label: 'me@outlook.com',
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
        },
      ] as never,
    });
    const block = q(`microsoft-account-${personal.key}`)!;
    expect(block.classList.contains('account-block')).toBe(true);
    expect(q(`microsoft-account-${personal.key}-status`)!.textContent).toBe('Connected. Checked just now.');
    expect(q(`account-outlook-mail-${personal.key}-status`)!.textContent).toBe('12 messages');
    expect(q(`disconnect-microsoft-${personal.key}`)!.textContent).toBe('Disconnect…');
    expect(block.querySelector('[data-testid$="-content"]')!.textContent).toBe('View imported data');
    expect(q(`microsoft-account-${lost.key}-status`)!.textContent).toContain('Sign-in needed');
    expect(q(`account-outlook-mail-${lost.key}-status`)!.textContent).toBe('2 messages kept');
    expect(q(`reconnect-outlook-mail-${lost.key}`)!.textContent).toBe('Sign in again');
    expect(q(`microsoft-account-${lost.key}`)!.querySelectorAll('[data-testid^="reconnect-"]')).toHaveLength(1);
    click(`reconnect-outlook-mail-${lost.key}`);
    expect(a.onConnect).toHaveBeenLastCalledWith('outlook-mail', lost.key);
  });

  it('calls the connect block an additional account after one is held', () => {
    show('microsoft', ms([personal]));
    expect(q('connect-block-state')!.textContent).toBe('Connect another account.');
  });
});

// Value: protects=the Outlook Mail row's Gmail-parity actions and the account's Disconnect rule from the spec table
// (specs/settings-brand-accounts "The Microsoft page"); fails_when=an importing account cannot be cancelled, Disconnect
// shows in a state the table does not allow, or Disconnect names no account; why_new=add-microsoft-outlook-mail 9.2
// review; seam=none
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
      [one('sign-in-needed'), true],
      [one('available', { id: '', count: 0 }), false],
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

  it('Disconnect asks about that account and carries no OAuth-era access page (browser-session-sources D11)', () => {
    const a = show('microsoft', ms([one('connected')]));
    click(`disconnect-microsoft-${key}`);
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'outlook-mail', mode: 'disconnect', accountId: 'o2' }),
    );
    expect(a.setRetention).toHaveBeenLastCalledWith(expect.not.objectContaining({ revokeUrl: expect.anything() }));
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
    { id: 'apple-contacts', status: 'error', error: 'Apple Contacts could not be read.' },
  ];

  it('lists Full Disk Access for Messages, every Apple app, then the app-accounts', () => {
    const a = show('apple', statuses);
    expect(
      [...container.querySelectorAll('[data-testid^="permission-"]')].map((p) => p.getAttribute('data-testid')),
    ).toEqual(['permission-full_disk_access']);
    expect(q('settings-apple-mac')!.contains(q('permission-full_disk_access'))).toBe(true);
    // This Mac holds Messages only: the 4 iCloud apps are in the Apple Account's block.
    expect(
      [...q('settings-apple-mac')!.querySelectorAll('.settings-app .settings-app__name')].map(
        (name) => name.textContent,
      ),
    ).toEqual(['Messages']);
    click('open-settings-full_disk_access');
    expect(a.onRevoke).toHaveBeenLastCalledWith(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    );
    expect(q('status-note-apple-contacts')!.textContent).toBe('Apple Contacts could not be read.');
  });

  // Value: protects="Messages on this Mac" is an account block in This Mac, and Messages keeps its own window and
  // Connect, with no browser connect block (CSCS 5.6); fails_when=Messages moves out of This Mac or gets a connect
  // block; why_new=clarify-source-connection-settings 5.6; seam=none
  it('shows Messages on this Mac in an account block inside This Mac, with its own connect steps', () => {
    const a = show('apple', [
      {
        id: 'imessage',
        status: 'connected',
        retainedAccounts: [{ id: 'i1', label: 'Messages on this Mac', count: 40, enabled: true, cleanup: null }],
      },
    ]);
    const block = q('retained-account-imessage-i1')!;
    expect(block.classList.contains('account-block')).toBe(true);
    expect(q('settings-apple-mac')!.contains(block)).toBe(true);
    expect(q('retained-account-imessage-i1-status')!.textContent).toBe('Connected.');
    expect(q('retained-app-imessage-i1-status')!.textContent).toBe('40 messages');
    expect(container.querySelector('[data-testid="connect-block-imessage"]')).toBeNull();
    click('disconnect-account-i1');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'imessage', mode: 'disconnect', accountId: 'i1' }),
    );
    show('apple', [{ id: 'imessage', status: 'not-connected' }]);
    expect(q('settings-apple-mac')!.contains(q('imessage-backfill-days'))).toBe(true);
    expect(q('settings-apple-mac')!.contains(q('connect-imessage'))).toBe(true);
  });

  it('connects Messages with its import window', () => {
    const a = show('apple', statuses);
    expect(q('imessage-backfill-days')).not.toBeNull();
    click('connect-imessage');
    expect(a.onConnect).toHaveBeenLastCalledWith('imessage');
  });

  it('acts on one calendar account, or one Mail account', () => {
    const current = statuses.map((status) =>
      status.id === 'apple-calendar'
        ? { ...status, accounts: [account('work@icloud.com', 'available', { label: 'Work' })] }
        : status,
    );
    const a = show('apple', current);
    click('connect-account-work@icloud.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('apple-calendar', 'work@icloud.com');
    choose('more-apple-mail', 'disconnect-apple-mail-m1');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'apple-mail', mode: 'disconnect', accountId: 'm1' }),
    );
  });

  // Value: protects=the Apple page has the connect block of the 1 Apple Account, 1 account block with the 4 iCloud
  // rows, and This Mac with Messages only (CSCS 5.3, SBA "The Apple page reflects this Mac"); a stopped Apple Account
  // offers Check again with the same check as the other providers (MSIR 15.2); fails_when=an iCloud app shows twice,
  // the facts are printed, the limit is not said, or Check again is missing or checks another account;
  // why_new=clarify-source-connection-settings 5.3, make-source-imports-resilient 15.2; seam=none
  const icloud = (state: Account['state'], count = 5): ConnectorState[] =>
    ['apple-mail', 'apple-contacts', 'apple-calendar', 'apple-notes'].map((id) => ({
      id,
      status: 'connected',
      accounts: [account('me@icloud.com', state, { id: `${id}-1`, count })],
    }));

  it('shows the connect block of the Apple Account before a sign-in, with the window of iCloud Mail', () => {
    const a = show('apple', [{ id: 'imessage', status: 'not-connected' }], { mailBackfillDays: 180 });
    expect(q('connect-block-apple')!.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Not connected. Connects iCloud Mail, Contacts, Calendar and Notes.',
    );
    expect(q('apple-mail-backfill-days-180')!.getAttribute('aria-pressed')).toBe('true');
    click('add-apple-account');
    expect(a.onConnect).toHaveBeenLastCalledWith('apple-mail');
    for (const fact of browserConnectWhatToKnow('apple')) expect(container.textContent).not.toContain(fact);
    expect(follows(q('connect-block-apple')!, q('settings-apple-mac')!)).toBe(true);
  });

  it('shows 1 account block with the 4 iCloud rows, and the limit of 1 Apple Account in the connect block', () => {
    show('apple', [...icloud('connected'), { id: 'imessage', status: 'not-connected' }]);
    const block = q('account-me@icloud.com')!;
    expect(block.classList.contains('account-block')).toBe(true);
    expect(container.querySelectorAll('.account-block')).toHaveLength(1);
    expect([...block.querySelectorAll('.settings-app__name')].map((name) => name.textContent)).toEqual([
      'iCloud Mail',
      'Contacts',
      'Calendar',
      'Notes',
    ]);
    expect(q('app-apple-contacts-me@icloud.com-status')!.textContent).toBe('5 cards');
    expect(follows(block, q('connect-block-apple')!)).toBe(true);
    expect(q('connect-block-apple')!.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Brief can connect only 1 Apple Account. me@icloud.com is in use.',
    );
    expect(q('add-apple-account')).toBeNull();
    expect(
      [...q('settings-apple-mac')!.querySelectorAll('.settings-app .settings-app__name')].map((n) => n.textContent),
    ).toEqual(['Messages']);
  });

  it('offers Check again on a stopped Apple Account, with the check of the other providers', () => {
    const a = show('apple', icloud('needs-update'));
    expect(q('account-me@icloud.com-status')!.textContent).toContain('Brief needs an update');
    expect(q('check-again-apple-me@icloud.com')!.textContent).toBe('Check again');
    click('check-again-apple-me@icloud.com');
    expect(a.onCheckBrowserAccount).toHaveBeenCalledWith('apple-mail', 'apple-mail-1');
    show('apple', icloud('connected'));
    expect(q('check-again-apple-me@icloud.com')).toBeNull();
  });

  it('offers Sign in again on an Apple Account whose session ended', () => {
    const a = show('apple', icloud('sign-in-needed'));
    expect(q('reconnect-apple-me@icloud.com')!.textContent).toBe('Sign in again');
    click('reconnect-apple-me@icloud.com');
    expect(a.onConnect).toHaveBeenLastCalledWith('apple-mail', 'me@icloud.com');
  });

  // Value: protects=every Apple job of the earlier page stays reachable in the Apple Account's block (review F8);
  // fails_when=an iCloud app with no account cannot be turned on, Notes or Contacts lose Reimport, kept iCloud data
  // loses its delete or retry, a pending operation with no account loses its Retry, or Messages shows twice;
  // why_new=CSCS review F8; seam=none
  const withoutNotes = (notes: Partial<ConnectorState> = {}): ConnectorState[] => [
    ...icloud('connected').filter((s) => s.id !== 'apple-notes'),
    { id: 'apple-notes', status: 'not-connected', ...notes } as ConnectorState,
  ];

  it('offers Connect on an iCloud app that has no account, in the Apple Account’s block', () => {
    const a = show('apple', withoutNotes());
    const block = q('account-me@icloud.com')!;
    expect([...block.querySelectorAll('.settings-app__name')].map((name) => name.textContent)).toEqual([
      'iCloud Mail',
      'Contacts',
      'Calendar',
      'Notes',
    ]);
    expect(block.contains(q('connect-apple-notes'))).toBe(true);
    expect(q('connect-apple-notes')!.textContent).toBe('Connect');
    click('connect-apple-notes');
    expect(a.onConnect).toHaveBeenLastCalledWith('apple-notes');
    // The block stays connected: the app that has no account does not change the status line.
    expect(q('account-me@icloud.com-status')!.textContent).toBe('Connected.');
  });

  it('keeps Reimport in the More menu of a connected Notes and Contacts row', () => {
    const a = show('apple', icloud('connected'));
    for (const source of ['apple-notes', 'apple-contacts'] as const) {
      expect(q('account-me@icloud.com')!.contains(q(`more-${source}`))).toBe(true);
      choose(`more-${source}`, `reimport-${source}`);
      expect(a.onConnect).toHaveBeenLastCalledWith(source);
    }
    expect(q('app-apple-mail-me@icloud.com')!.querySelector('[data-testid^="disconnect-account-"]')).toBeNull();
    expect(q('more-apple-mail')).not.toBeNull();
    choose('more-apple-mail', 'disconnect-apple-mail-me@icloud.com');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'apple-mail', mode: 'disconnect' }),
    );
    expect(q('more-apple-calendar')).toBeNull();
  });

  it('keeps Disconnect in More for an enabled retained Mail row only', () => {
    const retained = { id: 'm1', label: 'iCloud', count: 5, enabled: true, cleanup: null } as const;
    const a = show('apple', [{ id: 'apple-mail', status: 'connected', retainedAccounts: [retained] }]);
    expect(q('retained-app-apple-mail-m1')!.querySelector('[data-testid^="disconnect-account-"]')).toBeNull();
    choose('more-apple-mail', 'disconnect-apple-mail-m1');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'apple-mail', mode: 'disconnect', accountId: 'm1' }),
    );
    show('apple', [{ id: 'apple-mail', status: 'not-connected', retainedAccounts: [{ ...retained, enabled: false }] }]);
    expect(q('more-apple-mail')).toBeNull();
  });

  it('offers to delete kept iCloud data that has no account, in the block or on the page', () => {
    const a = show('apple', withoutNotes({ retainedData: true }));
    expect(q('account-me@icloud.com')!.contains(q('delete-data-apple-notes'))).toBe(true);
    expect(q('delete-data-apple-notes')!.textContent).toBe('Delete imported data');
    click('delete-data-apple-notes');
    expect(a.setRetention).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'apple-notes', mode: 'delete' }));
    // No Apple Account: the line is on the page.
    show('apple', [{ id: 'apple-notes', status: 'not-connected', cleanup: 'pending' } as ConnectorState]);
    expect(q('delete-data-apple-notes')!.textContent).toBe('Retry deletion');
    expect(container.querySelectorAll('[data-testid="delete-data-apple-notes"]')).toHaveLength(1);
  });

  it('shows a pending operation of an iCloud app that matches no account with its Retry', () => {
    const a = show('apple', [
      ...icloud('connected').filter((s) => s.id !== 'apple-notes'),
      {
        id: 'apple-notes',
        status: 'not-connected',
        pendingRetention: [{ operationId: 'op-1', mode: 'delete', accountIds: ['gone'], errorCode: null }],
      } as ConnectorState,
    ]);
    expect(q('pending-retention-apple-notes')).not.toBeNull();
    click('retry-retention-apple-notes');
    expect(a.onRetryRetention).toHaveBeenLastCalledWith('apple-notes', 'op-1');
  });

  it('shows Messages once when it holds an account, with its window and Connect in its block', () => {
    const kept = {
      id: 'imessage',
      status: 'not-connected',
      retainedAccounts: [{ id: 'i1', label: 'Messages on this Mac', count: 40, enabled: false, cleanup: null }],
    } as ConnectorState;
    const a = show('apple', [kept]);
    const mac = q('settings-apple-mac')!;
    expect([...mac.querySelectorAll('.settings-app .settings-app__name')].map((name) => name.textContent)).toEqual([
      'Messages',
    ]);
    expect(q('connector-imessage')).toBeNull();
    const block = q('retained-account-imessage-i1')!;
    expect(block.contains(q('imessage-backfill-days'))).toBe(true);
    expect(container.querySelectorAll('[data-testid="connect-imessage"]')).toHaveLength(1);
    click('connect-imessage');
    expect(a.onConnect).toHaveBeenLastCalledWith('imessage');
    show('apple', [
      { ...kept, status: 'connected', retainedAccounts: [{ ...kept.retainedAccounts![0]!, enabled: true }] },
    ]);
    expect([...mac.querySelectorAll('.settings-app .settings-app__name')].map((name) => name.textContent)).toEqual([
      'Messages',
    ]);
    expect(q('more-imessage')).toBeNull();
    expect(q('connect-imessage')).toBeNull();
  });
});

describe('WhatsApp', () => {
  it('adds a number from the header and signs one in again from its block', () => {
    const statuses: ConnectorState[] = [
      {
        id: 'whatsapp',
        status: 'connected',
        accounts: [account('whatsapp:+14155551234', 'sign-in-needed', { label: '+1 415 555 1234' })],
      },
    ];
    const a = show('whatsapp', statuses);
    click('relink-whatsapp-whatsapp:+14155551234');
    expect(a.onConnect).toHaveBeenLastCalledWith('whatsapp', 'whatsapp:+14155551234');
    const b = show('whatsapp', []);
    click('add-whatsapp-account');
    expect(b.onConnect).toHaveBeenLastCalledWith('whatsapp');
  });

  // Value: protects=the WhatsApp page links 1 number through the connect block, says "linked", and shows the number in
  // 1 account block with its chats, older history and files (CSCS 5.4, SBA "WhatsApp and Obsidian pages");
  // fails_when=the page says "connected", offers a second link, prints the facts or loses the history line;
  // why_new=clarify-source-connection-settings 5.4; seam=none
  const number = (state: Account['state']): ConnectorState[] => [
    {
      id: 'whatsapp',
      status: 'connected',
      accounts: [account('whatsapp:+14155551234', state, { label: '+1 415 555 1234', count: 30 })],
    },
  ];

  it('offers "Link a WhatsApp number" with Link and the window for new links, and prints no fact', () => {
    const a = show('whatsapp', [], { whatsappBackfillDays: 180 });
    const block = q('connect-block-whatsapp')!;
    expect(block.querySelector('h3')!.textContent).toBe('Link a WhatsApp number');
    expect(block.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Not linked. You need your phone with WhatsApp.',
    );
    expect(q('add-whatsapp-account')!.textContent).toBe('Link');
    expect(q('whatsapp-backfill-days-180')!.getAttribute('aria-pressed')).toBe('true');
    click('whatsapp-backfill-days-730');
    expect(a.setWhatsappBackfillDays).toHaveBeenLastCalledWith(730);
    for (const fact of browserConnectWhatToKnow('whatsapp')) expect(container.textContent).not.toContain(fact);
    expect(q('settings-whatsapp-new')).toBeNull();
  });

  // Value: protects=only a chat that waits for the phone reads "waiting for your phone"; a failed read and an unread
  // chat have their own counts (make-source-imports-resilient 10.5); fails_when=they count as a wait for the phone;
  // why_new=make-source-imports-resilient 10.5; seam=none
  it('counts older history that failed, or that waits until a chat is read, apart from a wait for the phone', () => {
    show('whatsapp', number('connected'), {
      whatsappHistory: {
        'whatsapp:+14155551234#id': {
          chats: 7,
          reached: 2,
          exhausted: 0,
          pending: 0,
          unanswered: 1,
          failed: 3,
          unread: 1,
        },
      },
    } as never);
    expect(q('account-whatsapp-whatsapp:+14155551234')!.textContent).toContain(
      'Older history: 2 of 7 chats complete, 1 waiting for your phone, 3 could not be read, 1 waits until you read it',
    );
  });

  it('shows the linked number in 1 account block with its chats, older history and files', () => {
    show('whatsapp', number('connected'), {
      whatsappHistory: {
        'whatsapp:+14155551234#id': { chats: 3, reached: 1, exhausted: 1, pending: 1, unanswered: 0 },
      },
    } as never);
    const block = q('account-whatsapp-whatsapp:+14155551234')!;
    expect(block.classList.contains('account-block')).toBe(true);
    expect(q('account-whatsapp-whatsapp:+14155551234-status')!.textContent).toBe('Linked.');
    expect(block.textContent).toContain('Older history: 2 of 3 chats complete, 1 waiting for your phone');
    expect(block.textContent).toContain('Brief downloads message attachments under 25 MB automatically.');
    expect(q('disconnect-whatsapp-whatsapp:+14155551234')!.textContent).toBe('Disconnect…');
    // Brief links 1 number: the connect block says so and offers no second link.
    expect(follows(block, q('connect-block-whatsapp')!)).toBe(true);
    expect(q('connect-block-whatsapp')!.querySelector('[data-testid="connect-block-state"]')!.textContent).toBe(
      'Brief can link only 1 WhatsApp number. +1 415 555 1234 is in use.',
    );
    expect(q('add-whatsapp-account')).toBeNull();
  });

  it('says Link again on the status line of a number whose link ended', () => {
    const a = show('whatsapp', number('sign-in-needed'));
    expect(q('relink-whatsapp-whatsapp:+14155551234')!.textContent).toBe('Link again');
    expect(
      q('account-whatsapp-whatsapp:+14155551234-status')!.contains(q('relink-whatsapp-whatsapp:+14155551234')),
    ).toBe(true);
    click('relink-whatsapp-whatsapp:+14155551234');
    expect(a.onConnect).toHaveBeenLastCalledWith('whatsapp', 'whatsapp:+14155551234');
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

  it('adds a workspace from the connect block, with the new-workspace window and the deletions note', () => {
    const a = show('slack', [{ id: 'slack', status: 'not-connected' }], slackActions());
    expect(q('connect-block-slack')!.contains(q('add-slack-workspace'))).toBe(true);
    expect(q('connect-block-slack')!.contains(q('slack-backfill-days'))).toBe(true);
    for (const fact of browserConnectWhatToKnow('slack')) expect(container.textContent).not.toContain(fact);
    expect(q('settings-slack-new')).toBeNull();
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
    expect(q(`app-slack-${key}-status`)!.textContent).toBe('40 messages');
    const note = q(`account-note-slack-${key}`)!;
    expect(note.textContent).toBe('Paused by Slack until 3:40 PM.');
    expect(note.className).toBe('settings-note');
    expect(q(`app-slack-${other}-status`)!.textContent).toBe('Importing');
    expect(q(`app-slack-${other}-detail`)!.textContent).toContain('3 messages so far');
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
    expect(q(`account-note-slack-${key}`)).toBeNull();
    // The status line says the condition and its action once.
    expect(q(`account-slack-${key}`)!.textContent).not.toContain('Slack ended Brief’s session');
    // Sign in again is the 1 action of the workspace's status line (CSCS 5.5).
    expect(q(`account-slack-${key}`)!.classList.contains('account-block')).toBe(true);
    expect(q(`account-slack-${key}-status`)!.contains(q(`sign-in-slack-${key}`))).toBe(true);
    expect(q(`sign-in-slack-${key}`)!.textContent).toBe('Sign in again');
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
    // The picker is the action of the Messages row; the window is a row of the workspace's block (CSCS 5.5).
    expect(q(`app-slack-${key}`)!.contains(q(`conversations-slack-${key}`))).toBe(true);
    expect(q(`account-slack-${key}`)!.contains(q(`slack-window-${key}`))).toBe(true);
    expect(q(`connect-block-slack`)!.contains(q(`slack-window-${key}`))).toBe(false);
    click(`conversations-slack-${key}`);
    expect(a.setSlackPicker).toHaveBeenLastCalledWith({ accountId: `${key}#id`, workspace: 'Acme' });
    click(`slack-window-${key}-730`);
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

  it('explains a replaced vault once and keeps its Reimport action', () => {
    const message = "A different folder is now at this vault's path. Choose Reimport to read it.";
    show('obsidian', [{ id: 'obsidian', status: 'connected', accounts: [vault({ state: 'replaced', message })] }]);
    const block = q('account-obsidian-Work Notes')!;
    expect(block.textContent!.split('A different folder is now at this vault').length - 1).toBe(1);
    expect(q('app-obsidian-Work Notes-status')!.textContent).toBe('12 notes');
    expect(q('reimport-obsidian-Work Notes')).not.toBeNull();
  });

  it('uses one kind control beneath the vault name', () => {
    show('obsidian', [{ id: 'obsidian', status: 'connected', accounts: [vault()] }]);
    const block = q('account-obsidian-Work Notes')!;
    const title = block.querySelector('.settings-account__title')!;
    const control = q('account-obsidian-Work Notes-kind');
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
    expect(q('account-obsidian-Work Notes')!.textContent).toContain('12 notes');
    const group = q('account-obsidian-Work Notes-kind')!;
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

  // Value: protects=a vault is an account block with its Notes row, and Obsidian keeps its own footer and its new-vault
  // choice, with no connect block (CSCS 5.6); fails_when=a vault loses its block form or the page gets a browser
  // connect block; why_new=clarify-source-connection-settings 5.6; seam=none
  it('shows each vault in an account block and keeps its own connect steps', () => {
    const a = show('obsidian', [{ id: 'obsidian', status: 'connected', accounts: [vault()] }]);
    const block = q('account-obsidian-Work Notes')!;
    expect(block.classList.contains('account-block')).toBe(true);
    expect(q('account-obsidian-Work Notes-status')!.textContent).toMatch(/^Connected\. Checked /);
    expect(block.textContent).toContain('/v');
    expect(q('app-obsidian-Work Notes-status')!.textContent).toBe('12 notes');
    expect(container.querySelector('[data-testid^="connect-block-"]')).toBeNull();
    expect(follows(block, q('settings-obsidian-new')!)).toBe(true);
    expect(follows(q('settings-obsidian-new')!, q('add-obsidian-vault')!)).toBe(true);
    click('disconnect-obsidian-Work Notes');
    expect(a.setRetention).toHaveBeenLastCalledWith(
      expect.objectContaining({ source: 'obsidian', mode: 'disconnect', accountId: 'a1' }),
    );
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
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('6 messages');
    expect(q('account-gmail-me@gmail.com-detail')!.textContent).toBe('checked just now');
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
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Importing');
    expect(q('google-account-me@gmail.com-status')!.textContent).toBe('Connected.');
    expect(q('account-gmail-me@gmail.com-detail')!.textContent).toBe(
      '40 messages so far · last batch 2 s ago · last completed check just now',
    );
    const entry = q('account-gmail-me@gmail.com-import')!;
    expect([...entry.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Signed in',
      'Reading messages',
      'Preparing search',
    ]);
    expect(q('cancel-gmail-me@gmail.com')).not.toBeNull();
  });

  it('shows a WhatsApp import and its last completed check without a progress snapshot', () => {
    const key = 'whatsapp:+15550001';
    show('whatsapp', [{ id: 'whatsapp', status: 'connected', accounts: [account(key, 'importing', { count: 6 })] }], {
      syncStatuses: [
        check(`${key}#id`, {
          source: 'whatsapp',
          status: 'checking',
          lastSuccessAt: Date.now() - 120_000,
          progress: undefined,
        }),
      ] as never,
    });
    expect(q(`app-whatsapp-${key}-status`)!.textContent).toBe('Importing');
    expect(q(`account-whatsapp-${key}-status`)!.textContent).toBe('Linked.');
    expect(q(`app-whatsapp-${key}-detail`)!.textContent).toContain('last completed check 2 min ago');
    expect(q(`app-whatsapp-${key}-import`)).toBeNull();
  });

  it('a routine check shows one line and no entry', () => {
    show('google', gmail, { syncStatuses: [check('me@gmail.com#id', { status: 'checking' })] as never });
    expect(q('account-gmail-me@gmail.com-import')).toBeNull();
    expect(q('google-account-me@gmail.com-status')!.textContent).toBe('Connected. Checked just now.');
  });

  it('uses current row progress to remove the headline time even when the account state says connected', () => {
    show('google', gmail, {
      syncStatuses: [check('me@gmail.com#id', { status: 'checking', progress: progress() })] as never,
    });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Importing');
    expect(q('google-account-me@gmail.com-status')!.textContent).toBe('Connected.');
  });

  it('a stale status read hides the entry rather than show it as current', () => {
    show('google', importingGmail, {
      syncStale: true,
      syncStatuses: [check('me@gmail.com#id', { progress: progress() })] as never,
    });
    expect(q('account-gmail-me@gmail.com-import')).toBeNull();
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Importing');
    expect(q('google-account-me@gmail.com-status')!.textContent).toBe('Connected.');
  });

  it('a caught-up row says what Brief holds, how far back and the last check', () => {
    show('google', gmail, {
      syncStatuses: [check('me@gmail.com#id', { oldestInWindow: new Date(2025, 9, 28, 12).getTime() })] as never,
    });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('6 messages');
    expect(q('account-gmail-me@gmail.com-detail')!.textContent).toBe('Back to Oct 28, 2025 · checked just now');
  });

  // Value: protects=a count that the status has not given yet reads "Counting…", never 0, and a counted 0 stays 0
  // (D5); fails_when=a connected account before its first check shows "0 messages"; why_new=clarify-source-connection-
  // settings 5.2; seam=none
  it('says Counting… for a count that no check has given yet, and 0 after a check', () => {
    const empty = [
      { id: 'gmail', status: 'connected', accounts: [account('me@gmail.com', 'connected', { count: 0 })] },
    ] as ConnectorState[];
    show('google', empty);
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('Counting…');
    show('google', empty, { syncStatuses: [check('me@gmail.com#id')] as never });
    expect(q('account-gmail-me@gmail.com-status')!.textContent).toBe('0 messages');
  });

  // Value: protects=an empty vault that Brief walked reads "0 notes", not "Counting…" until a scheduled check succeeds
  // (review F11); fails_when=a count with a last check still reads Counting…; why_new=CSCS review F11; seam=none
  it('takes the account’s last check as a known count', () => {
    const vault = account('obsidian:/v', 'connected', { id: 'v1', label: 'Empty', count: 0, lastCheck: Date.now() });
    show('obsidian', [{ id: 'obsidian', status: 'connected', accounts: [vault] }], {
      syncStatuses: [check('v1', { source: 'obsidian', lastSuccessAt: null })] as never,
    });
    expect(q('app-obsidian-Empty-status')!.textContent).toBe('0 notes');
  });

  it('a waiting Apple app keeps Cancel', () => {
    const a = show(
      'apple',
      [
        {
          id: 'apple-notes',
          status: 'connected',
          accounts: [account('me@icloud.com', 'connected', { id: 'notes-store' })],
        },
      ] as ConnectorState[],
      {
        connectingId: 'apple-notes',
        syncStatuses: [
          { ...check('notes-store', { status: 'queued', waitingBehind: 'apple-mail' }), source: 'apple-notes' },
        ] as never,
      },
    );
    expect(q('app-apple-notes-me@icloud.com-status')!.textContent).toMatch(/^Waiting · starts after Mail/);
    click('cancel-apple-notes');
    expect(a.onCancelConnect).toHaveBeenLastCalledWith('apple-notes');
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
    expect(block('m1').textContent).toContain('70 messages so far');
    expect(block('m2').textContent).toContain('300 messages so far');
    expect(block('m1').textContent).not.toContain('300');
    expect(block('m1').querySelector('.settings-import')).not.toBeNull();
  });

  it('one Apple Mail account shows its import once, in its own block, not again on its app row', () => {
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
    // The connect block draws its steps with the same entry: count the imports outside it.
    expect(
      [...container.querySelectorAll('.settings-import')].filter((e) => !e.closest('[data-testid^="connect-block-"]')),
    ).toHaveLength(1);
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

// Value: protects=each browser-session account state offers exactly the actions browserAccountStatus gives it
// (connected: import; Sign-in needed and Sign in again: Reconnect, no import; Brief needs an update: no import and no
// Reconnect), and the pre-sign-in notice shows only for sources on the browser path; fails_when=a state offers import or
// loses Reconnect, or the notice shows on the earlier path; why_new=add-browser-session-sources task 3.8; seam=none
describe('browser-session account states', () => {
  const browser = (id: string, accounts: Account[]): ConnectorState => ({
    id,
    status: 'connected',
    accounts,
  });
  const googleRows = (state: Account['state']): ConnectorState[] =>
    ['gmail', 'google-calendar', 'google-contacts', 'google-drive'].map((id) =>
      browser(id, [account('ada@example.com', state, { id: `${id}-1`, count: 2 })]),
    );

  it('says what a stopped or signed-out account keeps', () => {
    for (const state of ['needs-update', 'sign-in-needed'] as const) {
      show('google', googleRows(state));
      expect(q('account-gmail-ada@example.com-status')!.textContent).toBe('2 messages kept');
    }
  });

  it('does not add kept to an unknown count or a set-aside summary', () => {
    show('google', [browser('gmail', [account('empty@example.com', 'sign-in-needed')])]);
    expect(q('account-gmail-empty@example.com-status')!.textContent).toBe('Counting…');
    show('google', [
      browser('gmail', [account('held@example.com', 'sign-in-needed', { count: 3, setAside: { file: 1 } })]),
    ]);
    expect(q('account-gmail-held@example.com-status')!.textContent).toBe('3 messages imported. 1 file set aside.');
  });

  it('hides stale import progress and Cancel when an account needs sign-in', () => {
    for (const [brandId, source, key, accountTestId, appTestId, state] of [
      [
        'microsoft',
        'outlook-mail',
        'm1:ada@example.com',
        'microsoft-account-',
        'account-outlook-mail-',
        'sign-in-needed',
      ],
      ['slack', 'slack', 'slack:T1:U1', 'account-slack-', 'app-slack-', 'reconnect-needed'],
      ['whatsapp', 'whatsapp', 'whatsapp:+15550001', 'account-whatsapp-', 'app-whatsapp-', 'sign-in-again'],
    ] as const) {
      const held = account(key, state, { id: `${source}-1`, count: 4 });
      show(brandId, [browser(source, [held])], {
        syncStatuses: [
          {
            source,
            accountId: held.id,
            enabled: true,
            status: 'checking',
            lastAttemptAt: Date.now(),
            lastSuccessAt: null,
            nextEligibleAt: null,
            errorCode: null,
            filePending: 0,
            fileFailed: 0,
            projectionPending: 0,
            projectionFailed: 0,
            progress: {
              step: 'reading',
              read: { noun: 'messages', count: 4 },
              failed: false,
              readingDone: false,
              quietForMs: 1000,
              windowStartMs: null,
              reach: 'none',
            },
          },
        ] as never,
      });
      const block = q(`${accountTestId}${key}`)!;
      expect(block.textContent, brandId).toContain('Sign-in needed');
      expect(q(`${appTestId}${key}-status`)?.textContent, brandId).toBe('4 messages kept');
      expect(block.textContent, brandId).not.toContain('Importing');
      expect(block.querySelector('[data-testid*="-import"]'), brandId).toBeNull();
      expect(block.querySelector('[data-testid^="cancel-"]'), brandId).toBeNull();
    }
  });

  it('does not show old import progress for stopped, disconnected, or replaced accounts', () => {
    for (const [brandId, source, key, label, state, blockId, rowId] of [
      [
        'microsoft',
        'outlook-mail',
        'm1:stopped@example.com',
        'Stopped mail',
        'needs-update',
        'microsoft-account-m1:stopped@example.com',
        'account-outlook-mail-m1:stopped@example.com',
      ],
      [
        'microsoft',
        'outlook-mail',
        'm1:kept@example.com',
        'Kept mail',
        'disconnected-retained',
        'microsoft-account-m1:kept@example.com',
        'account-outlook-mail-m1:kept@example.com',
      ],
      [
        'obsidian',
        'obsidian',
        'obsidian:/vault',
        'Work Notes',
        'replaced',
        'account-obsidian-Work Notes',
        'app-obsidian-Work Notes',
      ],
    ] as const) {
      const held = account(key, state, { id: `${source}-1`, label, count: 4 });
      show(brandId, [browser(source, [held])], {
        syncStatuses: [
          {
            source,
            accountId: held.id,
            enabled: true,
            status: 'checking',
            lastAttemptAt: Date.now(),
            lastSuccessAt: null,
            nextEligibleAt: null,
            errorCode: null,
            filePending: 0,
            fileFailed: 0,
            projectionPending: 0,
            projectionFailed: 0,
            progress: {
              step: 'reading',
              read: { noun: 'messages', count: 4 },
              failed: false,
              readingDone: false,
              quietForMs: 1000,
              windowStartMs: null,
              reach: 'none',
            },
          },
        ] as never,
      });
      const block = q(blockId)!;
      expect(q(`${rowId}-status`)!.textContent, state).toBe(
        '4 ' + (source === 'obsidian' ? 'notes' : 'messages') + (state === 'replaced' ? '' : ' kept'),
      );
      expect(block.textContent, state).not.toContain('Importing');
      expect(q(`${rowId}-import`), state).toBeNull();
      expect(block.querySelector('[data-testid^="cancel-"]'), state).toBeNull();
    }
  });

  it('uses a reconnect-required sync status before stale progress on a connected account', () => {
    const key = 'slack:T1:U1';
    for (const state of ['connected', 'importing'] as const) {
      const held = account(key, state, { id: 'slack-1', label: 'Northwind', count: 4 });
      show('slack', [browser('slack', [held])], {
        syncStatuses: [
          {
            source: 'slack',
            accountId: held.id,
            enabled: true,
            status: 'reconnect-required',
            lastAttemptAt: Date.now(),
            lastSuccessAt: null,
            nextEligibleAt: null,
            errorCode: null,
            filePending: 0,
            fileFailed: 0,
            projectionPending: 0,
            projectionFailed: 0,
            progress: {
              step: 'reading',
              read: { noun: 'messages', count: 4 },
              failed: false,
              readingDone: false,
              quietForMs: 1000,
              windowStartMs: null,
              reach: 'none',
            },
          },
        ] as never,
      });
      expect(q(`account-slack-${key}-status`)!.textContent).toContain('Sign-in needed');
      expect(q(`app-slack-${key}-status`)!.textContent).toBe('4 messages');
      expect(q(`app-slack-${key}-import`)).toBeNull();
      expect(q(`cancel-slack-${key}`)).toBeNull();
    }
  });

  it('keeps a disconnected account state on its status line and shows the row count', () => {
    const key = 'm1:ada@example.com';
    show('microsoft', [browser('outlook-mail', [account(key, 'disconnected-retained', { count: 5 })])]);
    expect(q(`microsoft-account-${key}-status`)!.textContent).toContain('Disconnected. Imported data kept.');
    expect(q(`account-outlook-mail-${key}-status`)!.textContent).toBe('5 messages kept');
  });

  it('Google: Reconnect for an account that needs sign-in, none for a changed web app, import when connected', () => {
    for (const state of ['sign-in-needed', 'sign-in-again'] as const) {
      const a = show('google', googleRows(state));
      expect(q('reconnect-google-ada@example.com')).not.toBeNull();
      expect(q('disconnect-google-ada@example.com')).not.toBeNull();
      expect(container.querySelector('[data-testid^="reimport-"]')).toBeNull();
      click('reconnect-google-ada@example.com');
      expect(a.onConnect).toHaveBeenCalledWith('gmail', 'ada@example.com', true);
    }
    show('google', googleRows('needs-update'));
    expect(q('reconnect-google-ada@example.com')).toBeNull();
    expect(q('disconnect-google-ada@example.com')).not.toBeNull();
    expect(container.textContent).toContain('Brief needs an update');
    show('google', googleRows('connected'));
    expect(q('reconnect-google-ada@example.com')).toBeNull();
  });

  it('Microsoft, Slack and WhatsApp offer Reconnect for an account that needs sign-in, and none for a changed web app', () => {
    const cases = [
      ['microsoft', 'outlook-mail', 'a1:ada@contoso.com', 'reconnect-outlook-mail-'],
      ['slack', 'slack', 'slack:T1:U1', 'sign-in-slack-'],
      ['whatsapp', 'whatsapp', 'whatsapp:+15550001', 'relink-whatsapp-'],
    ] as const;
    for (const [brandId, source, key, action] of cases) {
      for (const state of ['sign-in-needed', 'sign-in-again'] as const) {
        show(brandId, [browser(source, [account(key, state, { count: 2 })])]);
        expect(q(`${action}${key}`), `${brandId} ${state}`).not.toBeNull();
      }
      show(brandId, [browser(source, [account(key, 'needs-update', { count: 2 })])]);
      expect(q(`${action}${key}`), `${brandId} needs-update`).toBeNull();
      expect(container.textContent).toContain('Brief needs an update');
    }
  });

  // Value: protects=an account that shows "Brief needs an update" is not a dead end: Check again sits next to Disconnect
  // on every brand and calls the check of that account; fails_when=the button is missing, is offered in another state or
  // checks another account; why_new=first real app import 2026-12-06; seam=none
  it('offers Check again next to Disconnect for an account that needs an update, and only then', () => {
    const a = show('google', googleRows('needs-update'));
    expect(q('check-again-google-ada@example.com')!.textContent).toBe('Check again');
    expect(q('disconnect-google-ada@example.com')).not.toBeNull();
    click('check-again-google-ada@example.com');
    expect(a.onCheckBrowserAccount).toHaveBeenCalledWith('gmail', 'gmail-1');
    show('google', googleRows('connected'));
    expect(q('check-again-google-ada@example.com')).toBeNull();
    const cases = [
      ['microsoft', 'outlook-mail', 'a1:ada@contoso.com', 'check-again-outlook-mail-', 'disconnect-microsoft-'],
      ['slack', 'slack', 'slack:T1:U1', 'check-again-slack-', 'disconnect-slack-'],
      ['whatsapp', 'whatsapp', 'whatsapp:+15550001', 'check-again-whatsapp-', 'disconnect-whatsapp-'],
    ] as const;
    for (const [brandId, source, key, check, disconnect] of cases) {
      const actions = show(brandId, [browser(source, [account(key, 'needs-update', { id: `${source}-9`, count: 2 })])]);
      expect(q(`${check}${key}`)!.textContent, brandId).toBe('Check again');
      expect(q(`${disconnect}${key}`), brandId).not.toBeNull();
      click(`${check}${key}`);
      expect(actions.onCheckBrowserAccount).toHaveBeenCalledWith(source, `${source}-9`);
      for (const state of ['connected', 'sign-in-needed'] as const) {
        show(brandId, [browser(source, [account(key, state, { id: `${source}-9`, count: 2 })])]);
        expect(q(`${check}${key}`), `${brandId} ${state}`).toBeNull();
      }
    }
  });

  it('lists the signed-in Google accounts that a Connect did not bind, and connects the chosen one', () => {
    const choice = {
      provider: 'google' as const,
      source: 'gmail',
      accounts: [
        { accountKey: 'ada@example.com', label: 'ada@example.com' },
        { accountKey: 'bo@example.com', label: 'bo@example.com' },
      ],
    };
    const a = show('google', googleRows('connected'), { signedInChoices: [choice] });
    expect(q('signed-in-choice-google')).not.toBeNull();
    click('signed-in-choice-connect-bo@example.com');
    expect(a.onConnectSignedIn).toHaveBeenCalledWith('gmail', ['bo@example.com']);
    show('microsoft', [browser('outlook-mail', [])], { signedInChoices: [choice] });
    expect(q('signed-in-choice-google')).toBeNull();
  });
});

// Value: protects=every source that signs in through the browser has its connect block, and every source kind shows
// its account in the account block (CSCS 5.7); fails_when=a brand page is left on the earlier Add button or account
// rows; why_new=clarify-source-connection-settings 5.7; seam=none
describe('connect block and account block on every brand page', () => {
  it.each(Object.entries(BROWSER_SOURCE_PROVIDER))('%s has the connect block of %s', (source, provider) => {
    show(SOURCE_DESCRIPTORS[source as SourceKind].brand, [{ id: source, status: 'not-connected' }]);
    expect(container.querySelectorAll(`[data-testid="connect-block-${provider}"]`)).toHaveLength(1);
    expect(q('browser-sign-in-notice-' + provider)).toBeNull();
  });

  it.each(Object.keys(SOURCE_DESCRIPTORS) as SourceKind[])('%s shows its account in an account block', (source) => {
    show(SOURCE_DESCRIPTORS[source].brand, [
      {
        id: source,
        status: 'connected',
        accounts: [account(`${source}-account`, 'connected', { label: `${source} account`, count: 3 })],
      },
    ]);
    const blocks = [...container.querySelectorAll('.account-block')];
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.querySelector('.settings-account__title')!.textContent).toBe(`${source} account`);
    expect(blocks[0]!.querySelectorAll('.settings-app')).toHaveLength(1);
    expect(blocks[0]!.querySelector('[data-testid$="-status"]')).not.toBeNull();
  });
});

// Value: protects=the app row of every source says its set-aside parts in 1 sentence and offers the list, and the account
// stays "Connected" (CSCS 4.4, SBA "Set-aside parts are shown on their app's row"); fails_when=a brand builds its rows
// without the parts, the status line repeats them, the mark is not need, or a row without parts changes;
// why_new=clarify-source-connection-settings 4.4; seam=brief().sourceSetAside
describe('set-aside parts on the app rows', () => {
  const checked = (accountId: string, source: string) => ({
    accountId,
    source,
    label: accountId,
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
  });

  it('Outlook Mail with 2 set-aside conversations: the sentence, "Show the 2" and the list', async () => {
    const held = { ...personal, count: 5_424, setAside: { thread: 2 } };
    const read = vi.fn(async () => [
      {
        kind: 'thread',
        reasonCode: 'outlook-mail-conversation-unavailable',
        firstFailedAt: Date.now() - 3_600_000,
        nextTryAt: null,
      },
    ]);
    setBriefForTests({ browserSignInProgress: async () => [], sourceSetAside: read });
    show('microsoft', ms([held]), { syncStatuses: [checked(personal.id, 'outlook-mail')] as never });
    const status = q(`account-outlook-mail-${personal.key}-status`)!;
    expect(status.textContent).toBe('5,424 messages imported. 2 conversations set aside.');
    expect(status.dataset.status).toBe('need');
    expect(q(`microsoft-account-${personal.key}-status`)!.textContent).toBe('Connected. Checked just now.');
    expect(container.textContent!.match(/set aside/g)).toHaveLength(1);
    const action = q<HTMLButtonElement>(`account-outlook-mail-${personal.key}-set-aside`)!;
    expect(action.textContent).toBe('Show the 2');
    await act(async () => action.click());
    expect(read).toHaveBeenCalledWith(personal.id);
    const sheet = document.querySelector('[data-testid$="-set-aside-sheet"]')!;
    expect(sheet.textContent).toContain('Outlook could not give 1 conversation.');
    expect(sheet.textContent).not.toContain('outlook-mail-conversation-unavailable');
    expect(sheet.textContent).not.toContain(personal.id);
  });

  it('leaves a row without set-aside parts unchanged', () => {
    show('microsoft', ms([personal]), { syncStatuses: [checked(personal.id, 'outlook-mail')] as never });
    expect(q(`account-outlook-mail-${personal.key}-status`)!.textContent).toBe('12 messages');
    expect(q(`account-outlook-mail-${personal.key}-status`)!.dataset.status).toBe('on');
    expect(container.querySelector('[data-testid$="-set-aside"]')).toBeNull();
  });

  it.each(Object.keys(SOURCE_DESCRIPTORS) as SourceKind[])('%s says its set-aside parts on its app row', (source) => {
    const held = account(`${source}-account`, 'connected', {
      label: `${source} account`,
      count: 3,
      setAside: { file: 1 },
    });
    show(SOURCE_DESCRIPTORS[source].brand, [{ id: source, status: 'connected', accounts: [held] }], {
      syncStatuses: [checked(held.id, source)] as never,
    });
    const block = container.querySelector('.account-block')!;
    const row = block.querySelector('.settings-app')!;
    const mark = row.querySelector('[data-status]') as HTMLElement;
    expect(mark.textContent).toBe(
      `3 ${source === 'apple-contacts' || source === 'google-contacts' ? 'cards' : SOURCE_DESCRIPTORS[source].recordNoun} imported. 1 file set aside.`,
    );
    expect(mark.dataset.status).toBe('need');
    expect(row.querySelector('[data-testid$="-set-aside"]')!.textContent).toBe('Show it');
    expect(block.querySelector('.account-block__status')!.textContent).not.toContain('set aside');
  });
});
