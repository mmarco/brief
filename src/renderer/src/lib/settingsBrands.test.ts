/** Settings by brand, then account, then app: the pure view model. */
import { describe, expect, it } from 'vitest';
import type { ConnectorState } from '../../../shared/web/types.js';
import type { SourceSyncSnapshot } from '../../../shared/web/sourceSyncStatus.js';
import type { ImportProgressView } from '../../../shared/web/importProgress.js';
import {
  BRIEF_SECTIONS,
  accountConnection,
  accountConnectionLine,
  accountGroupSummary,
  appRowText,
  appStatus,
  applePermissions,
  brandIndexSummary,
  brandViews,
  importEntryView,
  importStatus,
  settingsSection,
  type Account,
  type AppEntry,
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

it('prioritizes an error over a need across collapsed accounts', () => {
  const microsoft = brand(
    [
      row('outlook-mail', {
        accounts: [account('first@example.com', 'sign-in-needed'), account('second@example.com', 'needs-update')],
      }),
    ],
    'microsoft',
  );
  expect(accountGroupSummary(microsoft)).toContain('2 accounts · Brief needs an update');
});

it('includes a reconnect-required sync row in the collapsed account summary', () => {
  const microsoft = brand(
    [
      row('outlook-mail', {
        accounts: [account('first@example.com', 'connected'), account('second@example.com', 'connected')],
      }),
    ],
    'microsoft',
  );
  const sync = syncRow({ source: 'outlook-mail', accountId: 'second@example.com-id', status: 'reconnect-required' });
  expect(accountGroupSummary(microsoft, [sync])).toBe('2 accounts · Sign-in needed');
});

it('does not count a synthetic Apple app as connected after its only legacy account is hidden', () => {
  const apple = brand(
    [
      row('apple-calendar', {
        status: 'connected',
        accounts: [account('calendar-account:legacy', 'disconnected-retained')],
      }),
    ],
    'apple',
  );
  expect(apple.blocks).toHaveLength(0);
  expect(apple.summary.text).toBe('Not connected');
});

it('hides only confirmed retired local accounts from blocks, counts, and source status projections', () => {
  const epoch = '3e7da1be-8b74-4bdb-9e32-d2c1fc112233';
  const mailKey = JSON.stringify([epoch, 'local://mail/Inbox']);
  const input: ConnectorState[] = [
    row('apple-mail', {
      accounts: [
        account(mailKey, 'disconnected-retained', { label: 'Old Mail' }),
        account('me@icloud.com', 'connected', { label: 'iCloud Mail' }),
        account('unknown-format', 'disconnected-retained', { label: 'Unknown Mail' }),
      ],
      retainedAccounts: [
        { id: 'old-retained', key: mailKey, label: 'Old Retained', count: 0, enabled: false, cleanup: null },
      ],
    }),
    row('apple-calendar', { accounts: [account('calendar-account:ABC', 'disconnected-retained')] }),
    row('apple-contacts', { accounts: [account('contacts-store:local-unified-v1', 'disconnected-retained')] }),
    row('imessage', { accounts: [account('messages-store', 'connected', { label: 'Messages on this Mac' })] }),
  ];
  const apple = brand(input, 'apple');
  expect(apple.blocks.map((block) => block.title)).toEqual(['iCloud Mail', 'Unknown Mail', 'Messages on this Mac']);
  expect(apple.statuses.find((status) => status.id === 'apple-mail')?.accounts?.map((a) => a.label)).toEqual([
    'iCloud Mail',
    'Unknown Mail',
  ]);
  expect(apple.statuses.find((status) => status.id === 'apple-mail')?.retainedAccounts).toEqual([]);
  expect(input[0]?.accounts?.length).toBe(3);
});

it('keeps the controls for a legacy account while it has records or a pending cleanup', () => {
  const key = 'calendar-account:legacy';
  for (const extra of [{ count: 1 }, { count: 0, cleanup: 'pending' as const }]) {
    const status = row('apple-calendar', {
      accounts: [account(key, 'disconnected-retained')],
      retainedAccounts: [{ id: 'legacy', key, label: 'Calendar', enabled: false, cleanup: null, ...extra }],
    });
    const projection = brand([status], 'apple').statuses.find((item) => item.id === 'apple-calendar')!;
    expect(projection.accounts).toHaveLength(1);
    expect(projection.retainedAccounts).toHaveLength(1);
  }
});

it('uses source names instead of technical account keys in visible account titles', () => {
  const technical = '3e7da1be-8b74-4bdb-9e32-d2c1fc112233';
  const apple = brand(
    [
      row('apple-mail', { accounts: [account(technical, 'connected', { label: technical })] }),
      row('apple-notes', { accounts: [account('unknown', 'connected', { label: '' })] }),
    ],
    'apple',
  );
  expect(apple.blocks.map((block) => block.title)).toEqual(['Mail account on this Mac', 'Notes account on this Mac']);
});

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
      accounts: [account('me@gmail.com', 'connected'), account('me@work.com', 'available', { id: '' })],
    }),
    row('google-contacts', { status: 'connected', accounts: [account('me@gmail.com', 'connected')] }),
    row('google-drive', { accounts: [account('me@gmail.com', 'available', { id: '' })] }),
  ];

  it('shows two addresses across four sources as two blocks with four app rows each', () => {
    const google = brand(statuses, 'google');
    expect(google.blocks.map((b) => b.title)).toEqual(['me@gmail.com', 'me@work.com']);
    for (const block of google.blocks)
      expect(block.apps.map((a) => a.app)).toEqual(['Gmail', 'Calendar', 'Contacts', 'Drive']);
  });

  // Value: protects=the Small line says what the account is and leaves the connection to the status line (CSCS D4);
  // fails_when=it repeats "signed in", "sign-in ended" or "disconnected" beside the status line; why_new=CSCS follow-up
  it('says on each account line what the account is, never its connection and never when it was added', () => {
    expect(brand(statuses, 'google').blocks.map((b) => b.detail)).toEqual(['Google account', 'Google account']);
    const ended = statuses.map((s) =>
      s.id === 'google-contacts' ? { ...s, accounts: [account('me@gmail.com', 'reconnect-needed')] } : s,
    );
    expect(brand(ended, 'google').blocks[0]!.detail).toBe('Google account');
    const kept = [row('gmail', { accounts: [account('old@gmail.com', 'disconnected-retained', { count: 4 })] })];
    expect(brand(kept, 'google').blocks[0]!.detail).toBe('Google account');
    const deleting = [row('gmail', { accounts: [account('old@gmail.com', 'cleanup-pending', { count: 4 })] })];
    // The status line says that the data is being deleted (review F3), so the Small line does not repeat it.
    expect(brand(deleting, 'google').blocks[0]!.detail).toBe('Google account');
  });

  it('reads a source that holds no entry for an account as not imported', () => {
    const work = brand(statuses, 'google').blocks[1]!;
    const contacts = work.apps.find((a) => a.source === 'google-contacts')!;
    expect(contacts.account?.state).toBe('available');
    expect(appStatus(contacts)).toEqual({ kind: 'off', text: 'Not imported' });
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
      accounts: [account('me@icloud.com', 'connected', { label: 'iCloud', count: 4 })],
    }),
    row('imessage', { status: 'connected' }),
    row('apple-contacts', { status: 'error', error: 'Apple Contacts could not be read.' }),
  ];

  it('lists every Apple app, then app-accounts that never merge across apps', () => {
    const apple = brand(statuses, 'apple');
    expect(apple.mac.map((e) => e.app)).toEqual(['iCloud Mail', 'Notes', 'Calendar', 'Messages', 'Contacts']);
    // "iCloud" in Mail and in Calendar: no shared identifier, so two blocks.
    expect(apple.blocks.map((b) => `${b.title} (${b.detail})`)).toEqual([
      'iCloud (iCloud Mail account)',
      'iCloud (Calendar account)',
    ]);
  });

  it('names a failure first, then a missing permission', () => {
    expect(brand(statuses, 'apple').summary).toEqual({ kind: 'err', text: 'Contacts failed' });
    const denied = statuses.map((s) =>
      s.id === 'apple-contacts'
        ? row('apple-contacts')
        : s.id === 'imessage'
          ? { ...s, status: 'permission-denied' as const }
          : s,
    );
    expect(brand(denied, 'apple').summary).toEqual({ kind: 'need', text: 'Full Disk Access needed' });
    const fine = denied.map((s) => (s.id === 'imessage' ? { ...s, status: 'connected' as const } : s));
    expect(brand(fine, 'apple').summary).toEqual({ kind: 'on', text: '3 apps connected' });
  });

  it('gives an app-wide pending operation one home: its app row', () => {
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

  // Value: protects=an iCloud app with no account can be turned on again from the Apple Account's block, and a pending
  // operation of an iCloud app that matches no account keeps its Retry on the page (review F8); fails_when=the app
  // leaves the block, or the operation goes to a row that the page does not show; why_new=CSCS review F8; seam=none
  it('adds a not-imported row for each iCloud app with no account to the Apple Account’s block', () => {
    const held = (id: string) =>
      row(id, { status: 'connected', accounts: [account('me@icloud.com', 'connected', { id: `${id}-1` })] });
    const apple = brand(
      [held('apple-mail'), row('apple-notes'), held('apple-calendar'), held('apple-contacts')],
      'apple',
    );
    expect(apple.blocks).toHaveLength(1);
    const notes = apple.blocks[0]!.apps.find((app) => app.source === 'apple-notes')!;
    // The approved account page reads Mail, Calendar, Contacts, then Notes.
    expect(apple.blocks[0]!.apps.map((app) => app.source)).toEqual([
      'apple-mail',
      'apple-calendar',
      'apple-contacts',
      'apple-notes',
    ]);
    expect(notes).toMatchObject({ synthetic: true, account: { id: '', key: 'me@icloud.com', state: 'available' } });
    expect(apple.blocks[0]!.members.map((m) => m.source)).not.toContain('apple-notes');
    // A kept Apple Account gets no such row: its status line offers Connect.
    const kept = (id: string) =>
      row(id, { accounts: [account('me@icloud.com', 'disconnected-retained', { id: `${id}-1`, count: 3 })] });
    expect(brand([kept('apple-mail'), row('apple-notes')], 'apple').blocks[0]!.apps).toHaveLength(1);
  });

  it('puts a pending operation of an iCloud app that matches no account on the brand page', () => {
    const op = { operationId: 'op1', mode: 'delete' as const, accountIds: ['gone'], errorCode: null };
    const apple = brand([row('apple-notes', { pendingRetention: [op] })], 'apple');
    expect(apple.pending.map((p) => [p.source, p.op.operationId])).toEqual([['apple-notes', 'op1']]);
    expect(apple.mac.find((e) => e.source === 'apple-notes')!.pending).toBeUndefined();
  });

  it('shows a Mail account as connected with its count', () => {
    const mail = brand(statuses, 'apple').blocks[0]!.apps[0]!;
    expect(appStatus(mail)).toEqual({ kind: 'on', text: 'Connected · 8 messages' });
  });

  it('lists Full Disk Access as the one macOS permission, for Messages', () => {
    const granted = applePermissions(
      { permissions: { full_disk_access: 'granted', automation: 'unprompted' } },
      statuses,
    );
    expect(granted.map((p) => [p.label, p.uses, p.kind, p.text])).toEqual([
      ['Full Disk Access', 'Messages', 'on', 'Granted'],
    ]);
    expect(granted[0]!.url).toBe('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
    const denied = applePermissions(
      { permissions: { full_disk_access: 'granted', automation: 'unprompted' } },
      statuses.map((s) => (s.id === 'imessage' ? { ...s, status: 'permission-denied' as const } : s)),
    );
    expect(denied.map((p) => [p.kind, p.text])).toEqual([['need', 'Needed']]);
  });
});

describe('WhatsApp and Obsidian', () => {
  it('shows one block per number, and leaves its connection to the status line', () => {
    const statuses = [
      row('whatsapp', {
        status: 'connected',
        accounts: [
          account('whatsapp:+14155551234', 'connected', { label: '+1 415 555 1234', count: 30 }),
          account('whatsapp:+14155550000', 'sign-in-needed', { label: '+1 415 555 0000' }),
        ],
      }),
    ];
    const whatsapp = brand(statuses, 'whatsapp');
    expect(whatsapp.blocks.map((b) => b.title)).toEqual(['+1 415 555 1234', '+1 415 555 0000']);
    expect(whatsapp.blocks.map((b) => b.detail)).toEqual(['Linked device', 'Linked device']);
    expect(whatsapp.blocks[0]!.apps[0]!.app).toBe('Chats');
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
    expect(slack.blocks.map((b) => b.detail)).toEqual(['Slack workspace', 'Slack workspace · paused by Slack']);
    expect(appStatus(slack.blocks[0]!.apps[0]!)).toEqual({ kind: 'on', text: 'Signed in · 30 messages' });
    expect(slack.blocks[0]!.apps[0]!.app).toBe('Conversations');
    expect(slack.summary).toEqual({ kind: 'busy', text: '2 workspaces · 1 paused by Slack' });
    const lost = brand(
      [row('slack', { accounts: [account('slack:T1:U1', 'reconnect-needed', { label: 'Acme', slack: facts() })] })],
      'slack',
    );
    expect(lost.summary).toEqual({ kind: 'err', text: 'Sign in again needed' });
    expect(lost.blocks[0]!.detail).toBe('Slack workspace');
  });
});

// Value: protects=the brand list order and the Microsoft summary's urgency order (specs/settings-brand-accounts
// "Settings lists Brief pages and brands"); fails_when=Microsoft moves in the list, its address falls back to General,
// or admin approval outranks reconnect or ranks below pending retention; why_new=add-microsoft-outlook-mail 9.2; seam=none
describe('Microsoft', () => {
  const ms = (accounts: Account[], extra: Partial<ConnectorState> = {}) =>
    brand([row('outlook-mail', { accounts, ...extra })], 'microsoft');

  it('lists the brands in order: Apple, Google, Microsoft, WhatsApp, Slack, Obsidian', () => {
    expect(brandViews([]).map((b) => b.label)).toEqual([
      'Apple',
      'Google',
      'Microsoft',
      'WhatsApp',
      'Slack',
      'Obsidian',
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

  it('names a pending retention', () => {
    const pendingRetention = [{ operationId: 'op', mode: 'delete' as const, accountIds: ['b-id'], errorCode: null }];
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
      'reconnect-needed',
      'paused',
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
      expect(view.steps.map((s) => s.label)).toEqual([
        'Signed in',
        `Reading ${source === 'google-contacts' ? 'cards' : noun}`,
        'Preparing search',
      ]);
    }
  });

  it('shows an Obsidian reading total when the scan reports one', () => {
    const vault = appOf('obsidian', 'importing', 412, 'obsidian');
    const withTotal = importEntryView(
      vault,
      sync({
        source: 'obsidian',
        progress: progress({ read: { noun: 'notes', count: 412 }, of: { done: 412, total: 860 }, windowStartMs: null }),
      }),
      NOW,
    );
    expect(labels(withTotal)).toContainEqual(['Reading notes', 'now', '412 of 860 notes']);
    const withoutTotal = importEntryView(
      vault,
      sync({ source: 'obsidian', progress: progress({ read: { noun: 'notes', count: 412 }, windowStartMs: null }) }),
      NOW,
    );
    expect(labels(withoutTotal)).toContainEqual(['Reading notes', 'now', null]);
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

  // Value: protects=how far back a first import has reached while it runs (the owner's question on 2026-12-07): the
  // importing line names the oldest held date inside the window, and that date moves back as the walk goes; fails_when=
  // the date shows only after the import caught up; why_new=real app re-run 2026-12-07; seam=none
  it('Importing names how far back it has reached so far', () => {
    const gmail = appOf('gmail', 'importing', 900);
    const r = sync({ progress: progress(), oldestInWindow: new Date(2026, 9, 9, 12).getTime() });
    expect(importStatus(gmail, r)).toEqual({
      kind: 'busy',
      text: 'Importing · 1,204 messages so far · back to Oct 9, 2026',
    });
    const drive = appOf('google-drive', 'importing', 40);
    expect(
      importStatus(
        drive,
        sync({ source: 'google-drive', progress: progress({ read: { noun: 'files', count: 40 } }), oldestInWindow: 1 }),
      ),
    ).toEqual({ kind: 'busy', text: 'Importing · 40 files so far' });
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

  it('does not show an old failed import as active after sign-in ends', () => {
    const gmail = appOf('gmail', 'reconnect-needed', 3_120);
    const r = sync({
      status: 'reconnect-required',
      progress: progress({ failed: true, read: { noun: 'messages', count: 3_120 } }),
    });
    expect(importStatus(gmail, r)).toBeNull();
    expect(importEntryView(gmail, r, NOW)).toBeNull();
  });

  // Value: protects=a row reports each failure by its kind (make-source-imports-resilient D10, task 2.7); fails_when=
  // set-aside items read as a lost connection, a current source failure reads as connected, or a failed run with a code
  // reads "Importing"; why_new=task 2.7; seam=none
  it('reads a row with only set-aside items as connected, with the count', () => {
    const outlook = brand(
      [
        row('outlook-mail', {
          status: 'connected',
          accounts: [account('me@outlook.com', 'connected', { count: 5_424, setAside: { thread: 2 } })],
        }),
      ],
      'microsoft',
    ).blocks[0]!.apps.find((a) => a.source === 'outlook-mail')!;
    // The app row says the set-aside parts in its own sentence (clarify-source-connection-settings D7, `appRowText`), so
    // the status line does not say them again.
    expect(appStatus(outlook)).toEqual({ kind: 'on', text: 'Connected · 5,424 messages' });
    // With no recorded run failure, the set-aside parts do not stop the import.
    const r = sync({ accountId: 'me@outlook.com-id', source: 'outlook-mail', status: 'idle', errorCode: null });
    expect(importStatus(outlook, r)?.text ?? appStatus(outlook).text).toBe('Connected · 5,424 messages');
  });

  // Review M6: only a SourceItemError inside the item guard is set aside. A run that failed with an item code and
  // committed nothing after it is stuck, so the row says that the import stopped, in plain words.
  it('reads a current run failure with an item code as "Import stopped"', () => {
    const outlook = appOf('outlook-mail', 'connected', 300, 'microsoft');
    const r = sync({ source: 'outlook-mail', status: 'idle', errorCode: 'outlook-mail-body-fallback' });
    expect(importStatus(outlook, r)).toEqual({
      kind: 'err',
      text: 'Import stopped: 1 message has a body that Brief cannot read',
    });
  });

  it('reads a current source failure as "Import stopped", with its reason', () => {
    const contacts = appOf('google-contacts', 'connected', 300);
    const r = sync({ source: 'google-contacts', status: 'waiting-to-retry', errorCode: 'google-contacts-unavailable' });
    expect(importStatus(contacts, r)).toEqual({
      kind: 'err',
      text: 'Import stopped: Brief could not reach this source',
    });
    // An import unfinished with no current failure reads as connected.
    const unfinished = appOf('google-contacts', 'interrupted', 300);
    expect(importStatus(unfinished, sync({ source: 'google-contacts', status: 'idle' }))).toEqual({
      kind: 'on',
      text: 'Connected · 300 cards',
    });
    expect(importStatus(unfinished, r)?.text).toBe('Import stopped: Brief could not reach this source');
  });

  // Value: protects=the iMessage row reads its failure from the sync status, with the catalog's words
  // (make-source-imports-resilient 15.4); fails_when=a Mac store's row ignores a current failure, or shows a code;
  // why_new=task 15.4; seam=none
  it('reads a current failure of a Mac store row (iMessage) from the sync status, and clears it after a commit', () => {
    const state = { id: 'imessage' as const, status: 'connected' as const };
    const messages: AppEntry = {
      source: 'imessage',
      app: 'Messages',
      state,
      account: null,
      retained: { id: 'im-1', label: 'Messages on this Mac', count: 42, enabled: true, cleanup: null },
    };
    const failed = sync({ source: 'imessage', status: 'waiting-to-retry', errorCode: 'imessage-unavailable' });
    expect(importStatus(messages, failed)).toEqual({
      kind: 'err',
      text: 'Import stopped: Brief could not reach this source',
    });
    // The status read gives no failure after a later commit: the row reads as connected.
    expect(importStatus(messages, sync({ source: 'imessage', status: 'idle' }))).toBeNull();
    expect(appStatus(messages).text).toBe('Connected · 42 messages');
    // A disconnected store shows no old failure.
    expect(importStatus({ ...messages, retained: { ...messages.retained!, enabled: false } }, failed)).toBeNull();
  });

  it('shows the reason of a failed explicit run with a code, and not "Importing"', () => {
    const contacts = appOf('google-contacts', 'importing', 300);
    const r = sync({
      source: 'google-contacts',
      status: 'waiting-to-retry',
      errorCode: 'google-contacts-unavailable',
      progress: progress({ failed: true, read: { noun: 'contacts', count: 300 } }),
    });
    const status = importStatus(contacts, r)!;
    expect(status).toEqual({
      kind: 'err',
      text: 'Import stopped: Brief could not reach this source · 300 cards kept',
    });
    expect(status.text).not.toContain('Importing');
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

// Value: protects=the browser-session account states (add-browser-session-sources D7) read the same on every source
// that moves to the browser path; fails_when=a state shows its raw key or the wrong mark; why_new=task 3.2; seam=none
describe('browser-session account states', () => {
  const entry = (source: string, state: Account['state']) => ({
    source: source as never,
    app: 'App',
    state: row(source, { status: 'connected' }),
    account: account('a', state, { count: 3 }),
    retained: null,
  });

  it('labels each state on every moved source', () => {
    for (const source of ['gmail', 'google-calendar', 'outlook-mail', 'slack', 'whatsapp', 'apple-mail']) {
      expect(appStatus(entry(source, 'sign-in-needed'))).toEqual({
        kind: 'need',
        text: expect.stringMatching(/^Sign-in needed/),
      });
      expect(appStatus(entry(source, 'sign-in-again'))).toEqual({
        kind: 'need',
        text: expect.stringMatching(/^Sign in again/),
      });
      expect(appStatus(entry(source, 'needs-update'))).toEqual({
        kind: 'err',
        text: expect.stringMatching(/^Brief needs an update/),
      });
    }
  });
});

it('uses each Apple app noun for retained account counts', () => {
  for (const [source, noun] of [
    ['apple-mail', 'messages'],
    ['apple-notes', 'notes'],
    ['apple-contacts', 'cards'],
  ] as const) {
    const entry = {
      source,
      app: 'App',
      state: row(source, { status: 'not-connected' }),
      account: null,
      retained: { id: 'one', label: 'Old', count: 3, enabled: false, cleanup: null },
    };
    expect(appStatus(entry).text).toBe(`Disconnected; imported data kept · 3 ${noun}`);
  }
});

const NOW_9_DEC = Date.UTC(2026, 11, 9, 12);
const syncRow = (over: Partial<SourceSyncSnapshot> = {}): SourceSyncSnapshot => ({
  accountId: 'a-id',
  source: 'outlook-mail',
  label: null,
  enabled: true,
  status: 'idle',
  lastAttemptAt: null,
  lastSuccessAt: null,
  nextEligibleAt: null,
  errorCode: null,
  filePending: 0,
  fileFailed: 0,
  projectionPending: 0,
  projectionFailed: 0,
  ...over,
});

// Value: protects=the connection status line of an account is derived in 1 place from the browser account state and
// the sync status only (clarify-source-connection-settings D4); fails_when=a part failure changes the line, or a state
// gives the wrong action; why_new=task 4.1; seam=none
describe('accountConnection', () => {
  const NOW = NOW_9_DEC;
  const blockOf = (source: string, brandId: string, state: Account['state'], extra: Partial<Account> = {}) =>
    brand([row(source, { status: 'connected', accounts: [account('a', state, { count: 5, ...extra })] })], brandId)
      .blocks[0]!;

  it('gives connected with the last check for a connected account', () => {
    const block = blockOf('outlook-mail', 'microsoft', 'connected');
    const conn = accountConnection({ apps: block.apps, sync: [syncRow({ lastSuccessAt: NOW - 120_000 })] });
    expect(conn).toEqual({ state: 'connected', checkedAt: NOW - 120_000, action: null });
    expect(accountConnectionLine(conn, 'outlook-mail', NOW)).toEqual({
      kind: 'on',
      text: 'Connected. Checked 2 min ago.',
      actionLabel: null,
    });
  });

  it('gives connected with no check time before the first check', () => {
    const block = blockOf('slack', 'slack', 'importing');
    const conn = accountConnection({ apps: block.apps, sync: [] });
    expect(conn).toEqual({ state: 'connected', checkedAt: null, action: null });
    expect(accountConnectionLine(conn, 'slack', NOW).text).toBe('Connected.');
  });

  it.each([
    ['checking', 'Checking connection.'],
    ['unavailable', 'Temporarily unavailable.'],
    ['verified', 'Connected.'],
  ] as const)('projects %s over an old sync-only sign-in warning', (verification, text) => {
    const google = brand(
      [row('gmail', { status: 'connected', accounts: [account('a', 'connected', { verification })] })],
      'google',
    );
    const block = google.blocks[0]!;
    const sync = [syncRow({ source: 'gmail', status: 'reconnect-required', errorCode: 'sign-in-needed' })];
    expect(brandIndexSummary(google, sync).kind).toBe(
      { checking: 'busy', unavailable: 'off', verified: 'on' }[verification],
    );
    const line = accountConnectionLine(accountConnection({ apps: block.apps, sync }), 'gmail', NOW);
    expect(line.text).toBe(text);
    expect(line.actionLabel).toBeNull();
  });

  it('gives sign-in-needed with Sign in again for a lost session', () => {
    for (const state of ['sign-in-needed', 'sign-in-again', 'reconnect-needed'] as const) {
      const conn = accountConnection({ apps: blockOf('outlook-mail', 'microsoft', state).apps, sync: [] });
      expect(conn).toEqual({ state: 'sign-in-needed', checkedAt: null, action: 'sign-in-again' });
      expect(accountConnectionLine(conn, 'outlook-mail', NOW)).toEqual({
        kind: 'need',
        text: 'Sign-in needed.',
        actionLabel: 'Sign in again',
      });
    }
    // The sync status alone can say that the session ended.
    const ended = accountConnection({
      apps: blockOf('gmail', 'google', 'connected').apps,
      sync: [syncRow({ source: 'gmail', status: 'reconnect-required', lastSuccessAt: NOW - 60_000 })],
    });
    expect(ended).toEqual({ state: 'sign-in-needed', checkedAt: NOW - 60_000, action: 'sign-in-again' });
  });

  it('shows the same launch check for an enabled iCloud service with retained account rows', () => {
    const apple = brand(
      [
        row('apple-mail', {
          status: 'connected',
          retainedAccounts: [
            {
              id: 'mail',
              key: 'owner@example.com',
              label: 'Owner',
              count: 12,
              enabled: true,
              cleanup: null,
              verification: 'checking',
            },
          ],
        }),
      ],
      'apple',
    );
    const sync = [
      syncRow({ source: 'apple-mail', accountId: 'mail', status: 'reconnect-required', errorCode: 'sign-in-needed' }),
    ];
    expect(accountConnection({ apps: apple.blocks[0]!.apps, sync })).toMatchObject({ state: 'checking', action: null });
    expect(brandIndexSummary(apple, sync).kind).toBe('busy');
  });

  it('gives needs-update with Check again for a stopped account', () => {
    const conn = accountConnection({ apps: blockOf('slack', 'slack', 'needs-update').apps, sync: [] });
    expect(conn).toEqual({ state: 'needs-update', checkedAt: null, action: 'check-again' });
    expect(accountConnectionLine(conn, 'slack', NOW)).toEqual({
      kind: 'err',
      text: 'Stopped. Brief needs an update.',
      actionLabel: 'Check again',
    });
  });

  it('gives kept for a disconnected account with its data kept', () => {
    const conn = accountConnection({
      apps: blockOf('outlook-mail', 'microsoft', 'disconnected-retained').apps,
      sync: [],
    });
    expect(conn).toEqual({ state: 'kept', checkedAt: null, action: 'connect' });
    expect(accountConnectionLine(conn, 'outlook-mail', NOW)).toEqual({
      kind: 'off',
      text: 'Disconnected. Imported data kept.',
      actionLabel: 'Connect',
    });
  });

  // Value: protects=an account that is signed in and never imported does not read as disconnected; fails_when=it says
  // "Disconnected. Imported data kept." while Brief holds nothing; why_new=CSCS follow-up to task 4.1
  it('gives signed-in with Connect for a signed-in account that Brief never imported', () => {
    const conn = accountConnection({ apps: blockOf('outlook-mail', 'microsoft', 'available').apps, sync: [] });
    expect(conn).toEqual({ state: 'signed-in', checkedAt: null, action: 'connect' });
    expect(accountConnectionLine(conn, 'outlook-mail', NOW)).toEqual({
      kind: 'off',
      text: 'Signed in. Nothing imported yet.',
      actionLabel: 'Connect',
    });
    // An account with kept data stays kept, also when 1 app was never imported.
    const google = brand(
      [
        row('gmail', { status: 'connected', accounts: [account('a', 'disconnected-retained', { count: 5 })] }),
        row('google-calendar', { status: 'connected', accounts: [account('a', 'available', { count: 0 })] }),
      ],
      'google',
    ).blocks[0]!;
    expect(accountConnection({ apps: google.apps, sync: [] }).state).toBe('kept');
  });

  it('leaves connected when a part of an app failed', () => {
    const conn = accountConnection({
      apps: blockOf('outlook-mail', 'microsoft', 'connected').apps,
      sync: [
        syncRow({
          status: 'waiting-to-retry',
          errorCode: 'outlook-mail-conversation-unavailable',
          lastSuccessAt: NOW - 30_000,
        }),
      ],
    });
    expect(conn).toEqual({ state: 'connected', checkedAt: NOW - 30_000, action: null });
  });

  it('reads the 4 apps of a Google account as 1 sign-in and skips the apps it does not import', () => {
    const statuses = ['gmail', 'google-calendar', 'google-contacts'].map((id) =>
      row(id, { status: 'connected', accounts: [account('me@gmail.com', id === 'gmail' ? 'importing' : 'connected')] }),
    );
    const block = brand([...statuses, row('google-drive', { status: 'connected' })], 'google').blocks[0]!;
    expect(block.apps.some((app) => app.synthetic)).toBe(true);
    const conn = accountConnection({
      apps: block.apps,
      sync: [
        syncRow({ source: 'gmail', lastSuccessAt: NOW - 300_000 }),
        syncRow({ source: 'google-calendar', lastSuccessAt: NOW - 60_000 }),
      ],
    });
    // The newest check of the account's apps.
    expect(conn).toEqual({ state: 'connected', checkedAt: NOW - 60_000, action: null });
  });

  it('says linked for WhatsApp', () => {
    const on = accountConnection({ apps: blockOf('whatsapp', 'whatsapp', 'connected').apps, sync: [] });
    expect(accountConnectionLine(on, 'whatsapp', NOW).text).toBe('Linked.');
    const lost = accountConnection({ apps: blockOf('whatsapp', 'whatsapp', 'sign-in-needed').apps, sync: [] });
    expect(accountConnectionLine(lost, 'whatsapp', NOW).actionLabel).toBe('Link again');
    const checked = accountConnection({
      apps: blockOf('whatsapp', 'whatsapp', 'connected').apps,
      sync: [syncRow({ source: 'whatsapp', lastSuccessAt: NOW - 5_000 })],
    });
    expect(accountConnectionLine(checked, 'whatsapp', NOW).text).toBe('Linked. Checked just now.');
  });

  it('gives connected or kept from the connection state for iMessage and Obsidian', () => {
    const imessageOn = brand([row('imessage', { status: 'connected' })], 'apple').mac;
    expect(
      accountConnection({ apps: imessageOn, sync: [syncRow({ source: 'imessage', status: 'reconnect-required' })] }),
    ).toEqual({ state: 'connected', checkedAt: null, action: null });
    const imessageKept = brand([row('imessage', { status: 'not-connected', retainedData: true })], 'apple').mac;
    expect(accountConnection({ apps: imessageKept, sync: [] })).toEqual({
      state: 'kept',
      checkedAt: null,
      action: null,
    });
    const kept = blockOf('obsidian', 'obsidian', 'disconnected-retained');
    expect(accountConnection({ apps: kept.apps, sync: [] })).toEqual({ state: 'kept', checkedAt: null, action: null });
  });

  // Value: protects=an account whose data Brief deletes offers no Connect, for every provider (review F3); fails_when=a
  // deleting account reads "Disconnected. Imported data kept." with Connect; why_new=CSCS review F3; seam=none
  it('gives deleting with no action while Brief deletes the imported data', () => {
    for (const [source, brandId] of [
      ['outlook-mail', 'microsoft'],
      ['slack', 'slack'],
      ['whatsapp', 'whatsapp'],
      ['obsidian', 'obsidian'],
      ['gmail', 'google'],
    ] as const) {
      const conn = accountConnection({ apps: blockOf(source, brandId, 'cleanup-pending').apps, sync: [] });
      expect(conn, source).toEqual({ state: 'deleting', checkedAt: null, action: null });
      expect(accountConnectionLine(conn, source, NOW), source).toEqual({
        kind: 'busy',
        text: 'Deleting imported data.',
        actionLabel: null,
      });
    }
    const apple = brand(
      [
        row('imessage', {
          retainedAccounts: [{ id: 'm', label: 'Messages on this Mac', count: 3, enabled: false, cleanup: 'pending' }],
        }),
      ],
      'apple',
    ).blocks[0]!;
    expect(accountConnection({ apps: apple.apps, sync: [] }).state).toBe('deleting');
  });

  // Value: protects=a paused, missing or replaced account does not read "Connected." (review F12); fails_when=the status
  // line says Connected while the row says the vault is not available; why_new=CSCS review F12; seam=none
  it('gives paused, and the row words of an unavailable account, on the status line', () => {
    const paused = accountConnection({ apps: blockOf('outlook-mail', 'microsoft', 'paused').apps, sync: [] });
    expect(paused).toEqual({ state: 'paused', checkedAt: null, action: 'connect' });
    expect(accountConnectionLine(paused, 'outlook-mail', NOW)).toEqual({
      kind: 'off',
      text: 'Paused.',
      actionLabel: 'Connect',
    });
    const missing = blockOf('obsidian', 'obsidian', 'unavailable', { lastCheck: NOW - 90_000 });
    const conn = accountConnection({ apps: missing.apps, sync: [] });
    expect(conn).toEqual({
      state: 'unavailable',
      checkedAt: NOW - 90_000,
      action: null,
      reason: { kind: 'err', text: 'Vault not available' },
    });
    expect(accountConnectionLine(conn, 'obsidian', NOW)).toEqual({
      kind: 'err',
      text: 'Vault not available.',
      actionLabel: null,
    });
    const replaced = accountConnection({ apps: blockOf('obsidian', 'obsidian', 'replaced').apps, sync: [] });
    expect(accountConnectionLine(replaced, 'obsidian', NOW).text).toBe('Vault replaced; Reimport needed.');
    const denied = accountConnection({ apps: blockOf('obsidian', 'obsidian', 'permission-denied').apps, sync: [] });
    expect(accountConnectionLine(denied, 'obsidian', NOW)).toEqual({
      kind: 'need',
      text: 'macOS access needed.',
      actionLabel: null,
    });
    // An app that is on keeps the account connected.
    const google = brand(
      [
        row('gmail', { status: 'connected', accounts: [account('a', 'connected')] }),
        row('google-calendar', { status: 'connected', accounts: [account('a', 'unavailable')] }),
      ],
      'google',
    ).blocks[0]!;
    expect(accountConnection({ apps: google.apps, sync: [] }).state).toBe('connected');
  });
});

// Value: protects=each app row says what Brief holds in the app's own noun, its reach and its last check, and never
// shows 0 for a count it does not know (clarify-source-connection-settings D5); fails_when=a source gets another noun,
// a source without a window shows a reach, or an unknown count reads 0; why_new=task 4.2; seam=none
describe('appRowText', () => {
  const NOW = NOW_9_DEC;
  const DEC_9_2025 = Date.UTC(2025, 11, 9, 12);
  // The 13 sources: the noun of each, and whether it has an import window.
  const SOURCES = [
    ['gmail', 'messages', true],
    ['google-calendar', 'events', true],
    ['google-contacts', 'cards', false],
    ['google-drive', 'files', false],
    ['outlook-mail', 'messages', true],
    ['slack', 'messages', true],
    ['whatsapp', 'messages', true],
    ['apple-mail', 'messages', true],
    ['apple-contacts', 'cards', false],
    ['apple-calendar', 'events', true],
    ['apple-notes', 'notes', false],
    ['imessage', 'messages', true],
    ['obsidian', 'notes', false],
  ] as const;
  const progress = (count: number, quietForMs: number): ImportProgressView => ({
    step: 'reading',
    read: { noun: 'messages', count },
    failed: false,
    readingDone: false,
    quietForMs,
    windowStartMs: null,
    reach: 'none',
  });

  it('gives the count in the noun of each source, its reach where it has a window, and the last check', () => {
    for (const [source, noun, window] of SOURCES) {
      const sync = syncRow({ source, lastSuccessAt: NOW - 120_000, oldestInWindow: DEC_9_2025 });
      expect(appRowText({ source, count: 5_424, sync }, NOW), source).toEqual({
        label: `5,424 ${noun}`,
        detail: window ? 'Back to Dec 9, 2025 · checked 2 min ago' : 'checked 2 min ago',
      });
    }
  });

  it('gives "Counting…" and never 0 for a count that is not known yet', () => {
    for (const [source] of SOURCES) {
      const text = appRowText({ source, count: null, sync: null }, NOW);
      expect(text, source).toEqual({ label: 'Counting…', detail: '' });
      expect(text.label).not.toMatch(/\b0\b/);
    }
    // A known count of 0 stays 0.
    expect(appRowText({ source: 'gmail', count: 0, sync: null }, NOW).label).toBe('0 messages');
  });

  it('gives "Importing" with the count so far while an import runs', () => {
    for (const [source, noun, window] of SOURCES) {
      const sync = syncRow({
        source,
        lastSuccessAt: NOW - 600_000,
        oldestInWindow: DEC_9_2025,
        progress: progress(924, 11_000),
      });
      expect(appRowText({ source, count: 12, sync }, NOW), source).toEqual({
        label: 'Importing',
        detail: [
          `924 ${noun} so far`,
          ...(window ? ['back to Dec 9, 2025'] : []),
          'last batch 11 s ago',
          'last completed check 10 min ago',
        ].join(' · '),
      });
    }
    // The count so far is the higher of the run's count and the held count, also when the held count is not known.
    expect(
      appRowText(
        { source: 'gmail', count: 2_000, sync: syncRow({ source: 'gmail', progress: progress(924, 500) }) },
        NOW,
      ),
    ).toEqual({ label: 'Importing', detail: '2,000 messages so far · last batch just now' });
    expect(
      appRowText({ source: 'gmail', count: null, sync: syncRow({ source: 'gmail', progress: progress(0, 0) }) }, NOW),
    ).toEqual({ label: 'Importing', detail: '0 messages so far · last batch just now' });
  });

  it('names the last completed check while a newer import runs', () => {
    const sync = syncRow({ source: 'slack', lastSuccessAt: NOW - 600_000, progress: progress(25, 500) });
    expect(appRowText({ source: 'slack', count: 30, sync }, NOW)).toEqual({
      label: 'Importing',
      detail: '30 messages so far · last batch just now · last completed check 10 min ago',
    });
  });

  it('shows held counts and the last completed check when sign-in blocks an old progress snapshot', () => {
    const sync = syncRow({ source: 'slack', lastSuccessAt: NOW - 600_000, progress: progress(25, 500) });
    expect(appRowText({ source: 'slack', count: 30, sync, blocked: true }, NOW)).toEqual({
      label: '30 messages',
      detail: 'checked 10 min ago',
    });
  });

  it('shows a running import without a progress snapshot and dates its last completed check', () => {
    expect(appRowText({ source: 'gmail', count: null, sync: null, running: true }, NOW)).toEqual({
      label: 'Importing',
      detail: 'Counting…',
    });
    const sync = syncRow({ source: 'whatsapp', status: 'checking', lastSuccessAt: NOW - 300_000 });
    expect(appRowText({ source: 'whatsapp', count: 42, sync, running: true }, NOW)).toEqual({
      label: 'Importing',
      detail: '42 messages so far · last completed check 5 min ago',
    });
    expect(appRowText({ source: 'whatsapp', count: 42, sync, running: true, blocked: true }, NOW)).toEqual({
      label: '42 messages',
      detail: 'checked 5 min ago',
    });
  });

  // Value: protects=an app row with set-aside parts says what Brief imported and what it set aside in 1 sentence, and a
  // row with none is unchanged (clarify-source-connection-settings D7, SBA "Set-aside parts are shown on their app's
  // row"); fails_when=the sentence changes, a row without parts changes, or a running import loses "Importing";
  // why_new=CSCS 4.4; seam=none
  it('says the imported count and the set-aside parts in 1 sentence', () => {
    const sync = syncRow({ source: 'outlook-mail', lastSuccessAt: NOW - 120_000 });
    expect(appRowText({ source: 'outlook-mail', count: 5_424, sync, setAside: { thread: 2 } }, NOW)).toEqual({
      label: '5,424 messages imported. 2 conversations set aside.',
      detail: 'checked 2 min ago',
    });
    for (const [source, noun] of SOURCES) {
      expect(appRowText({ source, count: 3, sync: null, setAside: { file: 1 } }, NOW).label, source).toBe(
        `3 ${noun} imported. 1 file set aside.`,
      );
      // No set-aside part, or a count of 0: the row is unchanged.
      for (const setAside of [undefined, {}, { file: 0 }])
        expect(appRowText({ source, count: 3, sync: null, setAside }, NOW), source).toEqual(
          appRowText({ source, count: 3, sync: null }, NOW),
        );
    }
    // A count that is not known yet is not said as 0.
    expect(appRowText({ source: 'gmail', count: null, sync: null, setAside: { message: 2 } }, NOW).label).toBe(
      '2 messages set aside.',
    );
    // A running import says "Importing", as before.
    expect(
      appRowText(
        {
          source: 'gmail',
          count: 9,
          sync: syncRow({ source: 'gmail', progress: progress(9, 500) }),
          setAside: { message: 2 },
        },
        NOW,
      ).label,
    ).toBe('Importing');
  });

  it('says how long nothing new came while an import is quiet', () => {
    const sync = syncRow({ source: 'slack', progress: progress(40, 3 * 60_000) });
    expect(appRowText({ source: 'slack', count: 40, sync }, NOW)).toEqual({
      label: 'Importing',
      detail: '40 messages so far · no new messages for 3 min',
    });
  });
});

it('reports checking then sync delayed for a transient failure without a stopped import alarm', () => {
  const google = brand([row('gmail', { status: 'connected', accounts: [account('a', 'connected')] })], 'google');
  const sync = syncRow({
    source: 'gmail',
    status: 'waiting-to-retry',
    errorCode: 'source-check-failed',
    connection: {
      groupId: 'a',
      generation: '1',
      phase: 'checking',
      verifiedAt: null,
      retryAt: null,
      access: 'pending',
    },
  });
  expect(brandIndexSummary(google, [sync]).text).toContain('Checking connection');
  expect(importStatus(google.blocks[0]!.apps[0]!, sync)).toMatchObject({ kind: 'busy', text: 'Sync delayed' });
  sync.connection!.phase = 'verified';
  expect(brandIndexSummary(google, [sync]).text).toContain('Sync delayed');
});
