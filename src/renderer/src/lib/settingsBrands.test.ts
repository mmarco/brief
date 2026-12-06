/** Settings by brand, then account, then app: the pure view model. */
import { describe, expect, it } from 'vitest';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus.js';
import type { ImportProgressView } from '../../../shared/web/importProgress.js';
import {
  BRIEF_SECTIONS,
  appStatus,
  applePermissions,
  brandViews,
  importEntryView,
  importStatus,
  gmailSending,
  gmailStarSync,
  outlookStarSync,
  settingsSection,
  type Account,
} from './settingsBrands.js';

const account = (key: string, state: Account['state'], extra: Partial<Account> = {}): Account => ({
  id: `${key}-id`,
  key,
  label: key,
  count: 0,
  state,
  ...extra,
});
const row = (id: string, extra: Partial<ConnectorState> = {}): ConnectorState => ({
  id,
  status: 'not-connected',
  ...extra,
});
const brand = (statuses: ConnectorState[], id: string) => brandViews(statuses).find((b) => b.id === id)!;

describe('settingsSection', () => {
  it('opens a known section and falls back to General for anything else', () => {
    expect(settingsSection('google')).toBe('google');
    expect(settingsSection('ask')).toBe('search-and-assistant');
    // refresh-people-and-suggest-groups: People sits after General, before Ask.
    expect(settingsSection('people')).toBe('people');
    expect(BRIEF_SECTIONS.map((section) => section.id)).toEqual(['general', 'search-and-assistant', 'people']);
    expect(settingsSection(undefined)).toBe('general');
    expect(settingsSection('unknown')).toBe('general');
  });
});

// Value: protects=a Gmail entry reports sending only where it means something (a connected-family Gmail entry whose
// row says so) and the words Enable sending's answer puts on it; fails_when=sending shows on Calendar, on a paused or
// reconnect-needed entry, or the busy/withheld lines change; why_new=add-gmail-compose 6.6 R21; seam=none
describe('Gmail sending', () => {
  const gmailEntry = (state: Account['state'], sending?: 'allowed' | 'not-enabled', source = 'gmail') =>
    brand(
      [
        row(source, {
          status: 'connected',
          accounts: [account('me@gmail.com', state, sending ? { gmailSending: sending } : {})],
        }),
      ],
      'google',
    ).blocks[0]!.apps.find((a) => a.source === source)!;

  it('reads the row on a connected, importing or interrupted Gmail entry', () => {
    for (const state of ['connected', 'importing', 'interrupted'] as const) {
      expect(gmailSending(gmailEntry(state, 'not-enabled')), state).toEqual({
        state: 'not-enabled',
        text: 'Sending not enabled',
      });
      expect(gmailSending(gmailEntry(state, 'allowed')), state).toEqual({ state: 'allowed', text: 'Sending allowed' });
    }
  });

  it('says nothing without the field, outside the connected family, or on another Google app', () => {
    expect(gmailSending(gmailEntry('connected'))).toBeNull();
    for (const state of ['paused', 'reconnect-needed', 'scope-missing', 'disconnected-retained'] as const)
      expect(gmailSending(gmailEntry(state, 'not-enabled')), state).toBeNull();
    expect(gmailSending(gmailEntry('connected', 'not-enabled', 'google-calendar'))).toBeNull();
  });
});

// Value: protects=a Gmail entry reports star sync only in the connected family, with the words Settings shows;
// fails_when=star sync shows on Calendar or a paused entry, or its words drift; why_new=complete-uat-ws03 4.4; seam=none
describe('Gmail star sync', () => {
  const entry = (state: Account['state'], starSync?: 'allowed' | 'not-enabled', source = 'gmail') =>
    brand(
      [
        row(source, {
          status: 'connected',
          accounts: [account('me@gmail.com', state, starSync ? { gmailStarSync: starSync } : {})],
        }),
      ],
      'google',
    ).blocks[0]!.apps.find((a) => a.source === source)!;

  it('reads the row on a connected, importing or interrupted Gmail entry, and says nothing elsewhere', () => {
    for (const state of ['connected', 'importing', 'interrupted'] as const) {
      expect(gmailStarSync(entry(state, 'not-enabled')), state).toEqual({
        state: 'not-enabled',
        text: 'Star sync not allowed',
      });
      expect(gmailStarSync(entry(state, 'allowed')), state).toEqual({ state: 'allowed', text: 'Star sync allowed' });
    }
    expect(gmailStarSync(entry('connected'))).toBeNull();
    for (const state of ['paused', 'reconnect-needed', 'scope-missing', 'disconnected-retained'] as const)
      expect(gmailStarSync(entry(state, 'not-enabled')), state).toBeNull();
    expect(gmailStarSync(entry('connected', 'not-enabled', 'google-calendar'))).toBeNull();
  });
});

// Value: protects=an Outlook entry reports star sync only in the connected family, with the words Settings shows;
// fails_when=star sync shows on a paused entry, without the row's fact, or its words drift;
// why_new=complete-uat-ws03-chat-threads-stars 5.3; seam=none
describe('Outlook star sync', () => {
  const entry = (state: Account['state'], starSync?: 'allowed' | 'not-enabled') =>
    brand(
      [
        row('outlook-mail', {
          status: 'connected',
          accounts: [
            account('t:me@outlook.com', state, {
              microsoft: { accountType: 'personal', tenantDomain: null, ...(starSync ? { starSync } : {}) },
            }),
          ],
        }),
      ],
      'microsoft',
    ).blocks[0]!.apps[0]!;

  it('reads the row on a connected, importing or interrupted Outlook entry, and says nothing elsewhere', () => {
    for (const state of ['connected', 'importing', 'interrupted'] as const) {
      expect(outlookStarSync(entry(state, 'not-enabled')), state).toEqual({
        state: 'not-enabled',
        text: 'Star sync not allowed',
      });
      expect(outlookStarSync(entry(state, 'allowed')), state).toEqual({ state: 'allowed', text: 'Star sync allowed' });
    }
    expect(outlookStarSync(entry('connected'))).toBeNull();
    for (const state of ['paused', 'reconnect-needed', 'admin-approval-needed', 'disconnected-retained'] as const)
      expect(outlookStarSync(entry(state, 'not-enabled')), state).toBeNull();
  });
});

describe('Google', () => {
  const statuses = [
    row('gmail', {
      status: 'connected',
      accounts: [
        account('me@gmail.com', 'connected', { count: 12 }),
        account('me@work.com', 'importing', { count: 3 }),
      ],
    }),
    row('google-calendar', {
      status: 'connected',
      accounts: [account('me@gmail.com', 'connected'), account('me@work.com', 'scope-missing', { id: '' })],
    }),
    row('google-contacts', { status: 'connected', accounts: [account('me@gmail.com', 'connected')] }),
    row('google-drive', { accounts: [account('me@gmail.com', 'scope-missing', { id: '' })] }),
  ];

  it('shows two addresses across four sources as two blocks with four app rows each', () => {
    const google = brand(statuses, 'google');
    expect(google.blocks.map((b) => b.title)).toEqual(['me@gmail.com', 'me@work.com']);
    for (const block of google.blocks)
      expect(block.apps.map((a) => a.app)).toEqual(['Gmail', 'Calendar', 'Contacts', 'Drive']);
  });

  it('says on each account line whether its sign-in holds, worst first, and never when it was added', () => {
    expect(brand(statuses, 'google').blocks.map((b) => b.detail)).toEqual([
      'Google account · signed in',
      'Google account · signed in',
    ]);
    const ended = statuses.map((s) =>
      s.id === 'google-contacts' ? { ...s, accounts: [account('me@gmail.com', 'reconnect-needed')] } : s,
    );
    expect(brand(ended, 'google').blocks[0]!.detail).toBe('Google account · sign-in ended');
    const kept = [row('gmail', { accounts: [account('old@gmail.com', 'disconnected-retained', { count: 4 })] })];
    expect(brand(kept, 'google').blocks[0]!.detail).toBe('Google account · disconnected, imported data kept');
  });

  it('reads a source that holds no entry for an account as access not granted', () => {
    const work = brand(statuses, 'google').blocks[1]!;
    const contacts = work.apps.find((a) => a.source === 'google-contacts')!;
    expect(contacts.account?.state).toBe('scope-missing');
    expect(appStatus(contacts)).toEqual({ kind: 'off', text: 'Access not granted' });
    expect(appStatus(work.apps[0]!)).toEqual({ kind: 'busy', text: 'Importing now… · 3 messages' });
  });

  it('summarises importing accounts, and Not connected without one', () => {
    expect(brand(statuses, 'google').summary).toEqual({ kind: 'busy', text: '2 accounts · importing 1 of 4 apps' });
    expect(brand([], 'google').summary).toEqual({ kind: 'off', text: 'Not connected' });
  });

  it('puts a pending operation on the block that holds its account', () => {
    const pending = statuses.map((s) =>
      s.id === 'gmail'
        ? {
            ...s,
            pendingRetention: [
              { operationId: 'op1', mode: 'delete' as const, accountIds: ['me@work.com-id'], errorCode: null },
            ],
          }
        : s,
    );
    const google = brand(pending, 'google');
    expect(google.blocks[1]!.pending.map((p) => p.op.operationId)).toEqual(['op1']);
    expect(google.pending).toEqual([]);
    expect(google.summary.text).toBe('Deletion pending');
  });
});

describe('Apple', () => {
  const statuses = [
    row('apple-mail', {
      status: 'connected',
      retainedAccounts: [{ id: 'm1', label: 'iCloud', count: 8, enabled: true, cleanup: null }],
    }),
    row('apple-notes'),
    row('apple-calendar', {
      status: 'connected',
      accounts: [account('calendar-account:icloud', 'connected', { label: 'iCloud', count: 4 })],
    }),
    row('imessage', { status: 'connected' }),
    row('apple-contacts', { status: 'error', error: 'Native binding unavailable; rebuild required.' }),
  ];

  it('lists every app for this Mac, then app-accounts that never merge across apps', () => {
    const apple = brand(statuses, 'apple');
    expect(apple.mac.map((e) => e.app)).toEqual(['Mail', 'Notes', 'Calendar', 'Messages', 'Contacts']);
    // "iCloud" in Mail and in Calendar: no shared identifier, so two blocks.
    expect(apple.blocks.map((b) => `${b.title} (${b.detail})`)).toEqual([
      'iCloud (Mail account)',
      'iCloud (Calendar account)',
    ]);
  });

  it('names a failure first, then a missing permission', () => {
    expect(brand(statuses, 'apple').summary).toEqual({ kind: 'err', text: 'Contacts failed' });
    const denied = statuses.map((s) =>
      s.id === 'apple-contacts'
        ? row('apple-contacts')
        : s.id === 'apple-calendar'
          ? { ...s, status: 'permission-denied' as const }
          : s,
    );
    expect(brand(denied, 'apple').summary).toEqual({ kind: 'need', text: 'Calendar access needed' });
    const fine = denied.map((s) => (s.id === 'apple-calendar' ? { ...s, status: 'connected' as const } : s));
    expect(brand(fine, 'apple').summary).toEqual({ kind: 'on', text: '3 apps connected' });
  });

  it('gives an app-wide pending operation one home: its row for this Mac', () => {
    const pending = statuses.map((s) =>
      s.id === 'imessage'
        ? {
            ...s,
            pendingRetention: [
              { operationId: 'op9', mode: 'delete' as const, accountIds: ['messages-store'], errorCode: null },
            ],
          }
        : s,
    );
    const apple = brand(pending, 'apple');
    expect(apple.pending).toEqual([]);
    expect(apple.mac.find((e) => e.source === 'imessage')!.pending!.map((p) => p.op.operationId)).toEqual(['op9']);
    expect(apple.blocks.flatMap((b) => b.pending)).toEqual([]);
  });

  it('shows a Mail account as connected with its count', () => {
    const mail = brand(statuses, 'apple').blocks[0]!.apps[0]!;
    expect(appStatus(mail)).toEqual({ kind: 'on', text: 'Connected · 8 imported' });
  });

  it('lists the three macOS permissions, calendars write-only as needing full access', () => {
    const perms = applePermissions(
      {
        permissions: {
          full_disk_access: 'granted',
          contacts: 'unprompted',
          calendars: 'granted',
          automation: 'unprompted',
        },
      },
      statuses.map((s) => (s.id === 'apple-calendar' ? { ...s, status: 'permission-denied' as const } : s)),
    );
    expect(perms.map((p) => [p.label, p.kind, p.text])).toEqual([
      ['Full Disk Access', 'on', 'Granted'],
      ['Contacts', 'off', 'Not asked yet'],
      ['Calendars', 'need', 'Needs full calendar access'],
    ]);
    expect(perms[0]!.url).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
  });
});

describe('WhatsApp and Obsidian', () => {
  it('shows one block per number, and Link again first when a link was lost', () => {
    const statuses = [
      row('whatsapp', {
        status: 'connected',
        accounts: [
          account('whatsapp:+14155551234', 'connected', { label: '+1 415 555 1234', count: 30 }),
          account('whatsapp:+14155550000', 'link-lost', { label: '+1 415 555 0000' }),
        ],
      }),
    ];
    const whatsapp = brand(statuses, 'whatsapp');
    expect(whatsapp.blocks.map((b) => b.title)).toEqual(['+1 415 555 1234', '+1 415 555 0000']);
    expect(whatsapp.summary).toEqual({ kind: 'err', text: 'Link again needed' });
    expect(whatsapp.blocks.map((b) => b.detail)).toEqual(['Linked device · linked', 'Linked device · link ended']);
  });

  it('shows a vault with its path and counts', () => {
    const statuses = [
      row('obsidian', {
        status: 'connected',
        accounts: [account('obsidian:/Users/me/Vault', 'connected', { label: 'Vault', count: 9 })],
      }),
    ];
    const obsidian = brand(statuses, 'obsidian');
    expect(obsidian.blocks[0]).toMatchObject({ title: 'Vault', detail: '/Users/me/Vault' });
    expect(appStatus(obsidian.blocks[0]!.apps[0]!)).toEqual({ kind: 'on', text: 'Connected · 9 notes' });
    expect(obsidian.summary).toEqual({ kind: 'on', text: '1 vault' });
  });
});

describe('Slack', () => {
  const facts = (pausedUntil: number | null = null) => ({
    pausedUntil,
    needsSelection: false,
    windowDays: 365,
    reclaim: null,
    signsOut: true,
  });
  it('shows one block per workspace, Sign in again first when a session was lost, then a pause by Slack', () => {
    const statuses = [
      row('slack', {
        status: 'connected',
        accounts: [
          account('slack:T1:U1', 'connected', { label: 'Acme', count: 30, slack: facts() }),
          account('slack:T2:U2', 'interrupted', { label: 'Community', count: 5, slack: facts(Date.now() + 60_000) }),
        ],
      }),
    ];
    const slack = brand(statuses, 'slack');
    expect(slack.label).toBe('Slack');
    expect(slack.blocks.map((b) => b.title)).toEqual(['Acme', 'Community']);
    expect(slack.blocks.map((b) => b.detail)).toEqual([
      'Slack workspace · signed in',
      'Slack workspace · signed in, paused by Slack',
    ]);
    expect(appStatus(slack.blocks[0]!.apps[0]!)).toEqual({ kind: 'on', text: 'Signed in · 30 messages' });
    expect(slack.blocks[0]!.apps[0]!.app).toBe('Messages');
    expect(slack.summary).toEqual({ kind: 'busy', text: '2 workspaces · 1 paused by Slack' });
    const lost = brand(
      [row('slack', { accounts: [account('slack:T1:U1', 'reconnect-needed', { label: 'Acme', slack: facts() })] })],
      'slack',
    );
    expect(lost.summary).toEqual({ kind: 'err', text: 'Sign in again needed' });
    expect(lost.blocks[0]!.detail).toBe('Slack workspace · sign-in ended');
  });
});

// Value: protects=the brand list order and the Microsoft summary's urgency order (specs/settings-brand-accounts
// "Settings lists Brief pages and brands"); fails_when=Microsoft moves in the list, its address falls back to General,
// or admin approval outranks reconnect or ranks below pending retention; why_new=add-microsoft-outlook-mail 9.2; seam=none
describe('Microsoft', () => {
  const ms = (accounts: Account[], extra: Partial<ConnectorState> = {}) =>
    brand([row('outlook-mail', { accounts, ...extra })], 'microsoft');

  it('lists the brands in order: Apple, Google, Microsoft, WhatsApp, Obsidian, Slack', () => {
    expect(brandViews([]).map((b) => b.label)).toEqual([
      'Apple',
      'Google',
      'Microsoft',
      'WhatsApp',
      'Obsidian',
      'Slack',
    ]);
  });

  it('opens /settings/microsoft', () => {
    expect(settingsSection('microsoft')).toBe('microsoft');
  });

  it('names Reconnect needed when one account needs reconnect and another imports', () => {
    expect(ms([account('a', 'reconnect-needed'), account('b', 'importing', { count: 4 })]).summary).toEqual({
      kind: 'err',
      text: 'Reconnect needed',
    });
  });

  it('ranks Admin approval needed after reconnect and before pending retention', () => {
    expect(ms([account('a', 'admin-approval-needed', { id: '' }), account('b', 'reconnect-needed')]).summary).toEqual({
      kind: 'err',
      text: 'Reconnect needed',
    });
    const pendingRetention = [{ operationId: 'op', mode: 'delete' as const, accountIds: ['b-id'], errorCode: null }];
    expect(
      ms([account('a', 'admin-approval-needed', { id: '' }), account('b', 'cleanup-pending')], { pendingRetention })
        .summary,
    ).toEqual({ kind: 'need', text: 'Admin approval needed' });
    expect(ms([account('b', 'cleanup-pending')], { pendingRetention }).summary).toEqual({
      kind: 'busy',
      text: 'Deletion pending',
    });
  });

  it("holds a pending delete on its account's own block", () => {
    const pendingRetention = [{ operationId: 'op', mode: 'delete' as const, accountIds: ['b-id'], errorCode: null }];
    const microsoft = ms(
      [account('b', 'cleanup-pending', { microsoft: { accountType: 'work', tenantDomain: null } })],
      {
        pendingRetention,
      },
    );
    expect(microsoft.pending).toEqual([]);
    expect(microsoft.blocks[0]!.pending.map((p) => p.op.operationId)).toEqual(['op']);
  });
});

describe('Every state has a home', () => {
  it('renders every account state of every source somewhere', () => {
    const states: Account['state'][] = [
      'connected',
      'importing',
      'interrupted',
      'available',
      'disconnected-retained',
      'cleanup-pending',
      'permission-denied',
      'account-missing',
      'scope-missing',
      'reconnect-needed',
      'paused',
      'link-lost',
      'unavailable',
      'replaced',
    ];
    for (const source of ['gmail', 'apple-calendar', 'whatsapp', 'obsidian', 'slack']) {
      const statuses = [row(source, { accounts: states.map((state, i) => account(`${source}:${i}`, state)) })];
      const entries = brandViews(statuses).flatMap((b) => b.blocks.flatMap((block) => block.apps));
      expect(entries.length, source).toBe(states.length);
      for (const entry of entries)
        expect(appStatus(entry).text.length, `${source} ${entry.account?.state}`).toBeGreaterThan(0);
    }
  });
});

// Value: protects=every importing app row says only what Brief holds, in the spec's exact words (show-import-progress
// D5, D8, settings-brand-accounts "An importing app row shows what Brief is reading"); fails_when=a step, total, date or
// count is invented or worded differently, or a routine check or restart opens an entry; why_new=new wording; seam=none
describe('import progress wording', () => {
  const NOW = Date.UTC(2026, 9, 28, 12);
  const WINDOW = Date.UTC(2025, 9, 28);
  const appOf = (source: string, state: Account['state'], count: number, brandId = 'google') =>
    brand(
      [row(source, { status: 'connected', accounts: [account('me@gmail.com', state, { count })] })],
      brandId,
    ).blocks[0]!.apps.find((a) => a.source === source)!;
  const sync = (over: Partial<SourceSyncSnapshot> = {}): SourceSyncSnapshot => ({
    accountId: 'me@gmail.com-id',
    source: 'gmail',
    label: null,
    enabled: true,
    status: 'checking',
    lastAttemptAt: NOW - 1_000,
    lastSuccessAt: NOW - 120_000,
    nextEligibleAt: null,
    errorCode: null,
    filePending: 0,
    fileFailed: 0,
    projectionPending: 0,
    projectionFailed: 0,
    ...over,
  });
  const progress = (over: Partial<ImportProgressView> = {}): ImportProgressView => ({
    step: 'reading',
    read: { noun: 'messages', count: 1_204 },
    failed: false,
    readingDone: false,
    quietForMs: 4_000,
    windowStartMs: WINDOW,
    reach: 'none',
    ...over,
  });
  const labels = (v: ReturnType<typeof importEntryView>) => v!.steps.map((s) => [s.label, s.state, s.detail ?? null]);

  it('Gmail first import', () => {
    const gmail = appOf('gmail', 'importing', 900);
    // Files waiting already show on the row's own detail line ("Files: 3 waiting to copy"): never twice.
    const r = sync({ filePending: 3, progress: progress() });
    expect(importStatus(gmail, r)).toEqual({ kind: 'busy', text: 'Importing · 1,204 messages so far' });
    const view = importEntryView(gmail, r, NOW)!;
    expect(labels(view)).toEqual([
      ['Signed in', 'done', null],
      ['Reading messages', 'now', null],
      ['Preparing search', 'next', null],
    ]);
    expect(view.reach).toBeNull();
    expect(view.facts).toEqual(['Latest batch 4 s ago']);
  });

  it('Oldest-first walk', () => {
    const cal = appOf('apple-calendar', 'importing', 10, 'apple');
    const span = { oldest: WINDOW, newest: new Date(2026, 5, 7, 12).getTime() };
    const view = importEntryView(
      cal,
      sync({
        source: 'apple-calendar',
        progress: progress({ reach: 'oldest-first', span, read: { noun: 'events', count: 10 } }),
      }),
      NOW,
    )!;
    expect(view.reach).toEqual({
      from: WINDOW,
      to: NOW,
      filled: { from: WINDOW, to: span.newest },
      label: 'up to Jun 7, 2026',
    });
  });

  it('a newest-first walk fills from today back and names "back to"', () => {
    const gmail = appOf('gmail', 'importing', 10);
    const span = { oldest: new Date(2026, 5, 7, 12).getTime(), newest: NOW };
    const view = importEntryView(gmail, sync({ progress: progress({ reach: 'newest-first', span }) }), NOW)!;
    expect(view.reach).toEqual({
      from: WINDOW,
      to: NOW,
      filled: { from: span.oldest, to: NOW },
      label: 'back to Jun 7, 2026',
    });
  });

  it('Listing with a known total', () => {
    const cal = appOf('google-calendar', 'importing', 30);
    const listing = sync({
      source: 'google-calendar',
      progress: progress({ step: 'listing', read: { noun: 'events', count: 0 } }),
    });
    expect(importStatus(cal, listing)).toEqual({ kind: 'busy', text: 'Importing · listing calendars' });
    expect(labels(importEntryView(cal, listing, NOW))[1]).toEqual(['Listing calendars', 'now', null]);
    const reading = sync({
      source: 'google-calendar',
      progress: progress({
        read: { noun: 'events', count: 30 },
        listed: { noun: 'calendars', total: 5 },
        of: { done: 3, total: 5 },
      }),
    });
    expect(labels(importEntryView(cal, reading, NOW))).toEqual([
      ['Signed in', 'done', null],
      ['Listing calendars', 'done', '5 calendars'],
      ['Reading events', 'now', '3 of 5 calendars'],
      ['Preparing search', 'next', null],
    ]);
  });

  it('Source without a time window', () => {
    for (const source of ['google-contacts', 'google-drive'] as const) {
      const app = appOf(source, 'importing', 3);
      const noun = source === 'google-drive' ? 'files' : 'contacts';
      const view = importEntryView(
        app,
        sync({ source, progress: progress({ read: { noun, count: 3 }, windowStartMs: null }) }),
        NOW,
      )!;
      expect(view.reach).toBeNull();
      expect(view.steps.map((s) => s.label)).toEqual(['Signed in', `Reading ${noun}`, 'Preparing search']);
    }
  });

  it('Nothing new for a while', () => {
    const gmail = appOf('gmail', 'importing', 10);
    const quiet = importEntryView(
      gmail,
      sync({ progress: progress({ quietForMs: 3 * 60_000, slowReason: 'provider-pacing' }) }),
      NOW,
    )!;
    expect(quiet.facts).toEqual(['No new messages for 3 min', 'Google is slowing Brief down; it keeps trying']);
    const hours = importEntryView(gmail, sync({ progress: progress({ quietForMs: 2 * 3_600_000 }) }), NOW)!;
    expect(hours.facts).toEqual(['No new messages for 2 h']);
    const now = importEntryView(gmail, sync({ progress: progress({ quietForMs: 300 }) }), NOW)!;
    expect(now.facts).toEqual(['Latest batch just now']);
  });

  it('Preparing search', () => {
    const gmail = appOf('gmail', 'connected', 1_204);
    const r = sync({ projectionPending: 204, progress: progress({ step: 'preparing-search', readingDone: true }) });
    expect(importStatus(gmail, r)).toEqual({ kind: 'busy', text: 'Preparing search · 1,204 messages' });
    const view = importEntryView(gmail, r, NOW)!;
    expect(labels(view)).toEqual([
      ['Signed in', 'done', null],
      ['Reading messages', 'done', null],
      ['Preparing search', 'now', '1,000 of 1,204 ready'],
    ]);
    expect(view.facts).toEqual(['Items are already in Content and Inbox; search fills in as this finishes']);
  });

  it('Caught up', () => {
    const gmail = appOf('gmail', 'connected', 12_480);
    expect(importStatus(gmail, sync({ status: 'idle', oldestInWindow: new Date(2025, 9, 28, 12).getTime() }))).toEqual({
      kind: 'on',
      text: 'Connected · 12,480 messages · back to Oct 28, 2025',
    });
    const drive = appOf('google-drive', 'connected', 40);
    expect(importStatus(drive, sync({ source: 'google-drive', status: 'idle', oldestInWindow: 1 }))).toBeNull();
  });

  it('Waiting behind another app', () => {
    const notes = brand([row('apple-notes', { status: 'connected' })], 'apple').mac.find(
      (a) => a.source === 'apple-notes',
    )!;
    expect(importStatus(notes, sync({ source: 'apple-notes', status: 'queued', waitingBehind: 'apple-mail' }))).toEqual(
      {
        kind: 'off',
        text: 'Waiting · starts after Mail',
      },
    );
  });

  it('Import fails mid-walk', () => {
    const gmail = appOf('gmail', 'reconnect-needed', 3_120);
    const r = sync({
      status: 'reconnect-required',
      progress: progress({ failed: true, read: { noun: 'messages', count: 3_120 } }),
    });
    expect(importStatus(gmail, r)).toEqual({ kind: 'err', text: 'Import stopped · 3,120 messages kept' });
    expect(importEntryView(gmail, r, NOW)!.steps[1]).toMatchObject({ label: 'Reading messages', state: 'failed' });
  });

  it('Restart during an import', () => {
    const gmail = appOf('gmail', 'importing', 900);
    expect(importEntryView(gmail, sync(), NOW)).toBeNull();
    expect(importStatus(gmail, sync())).toBeNull();
  });

  it('Routine check', () => {
    const gmail = appOf('gmail', 'connected', 900);
    expect(importEntryView(gmail, sync({ status: 'checking' }), NOW)).toBeNull();
  });

  it('Between dispatches', () => {
    const gmail = appOf('gmail', 'importing', 900);
    const r = sync({ status: 'idle', progress: progress({ quietForMs: 30_000 }) });
    expect(importStatus(gmail, r)).toEqual({ kind: 'busy', text: 'Importing · 1,204 messages so far' });
    expect(importEntryView(gmail, r, NOW)).not.toBeNull();
  });

  it('omits an unknown total, never 0', () => {
    const gmail = appOf('gmail', 'importing', 0);
    const view = importEntryView(gmail, sync({ progress: progress({ read: { noun: 'messages', count: 0 } }) }), NOW)!;
    expect(JSON.stringify(view)).not.toMatch(/ of 0|\b0 (messages|calendars)/);
    expect(view.steps.every((s) => s.detail === undefined)).toBe(true);
  });

  it('counts the durable records when the run has reported fewer', () => {
    const gmail = appOf('gmail', 'importing', 5_000);
    expect(importStatus(gmail, sync({ progress: progress({ read: { noun: 'messages', count: 25 } }) }))?.text).toBe(
      'Importing · 5,000 messages so far',
    );
  });

  it('brand summary names apps importing', () => {
    const one = brand(
      [
        row('gmail', { status: 'connected', accounts: [account('me@gmail.com', 'importing')] }),
        row('google-calendar', { status: 'connected', accounts: [account('me@gmail.com', 'importing')] }),
        row('google-contacts', { status: 'connected', accounts: [account('me@gmail.com', 'interrupted')] }),
        row('google-drive', { status: 'connected', accounts: [account('me@gmail.com', 'connected')] }),
      ],
      'google',
    );
    expect(one.summary).toEqual({ kind: 'busy', text: '1 account · importing 3 of 4 apps' });
  });
});
