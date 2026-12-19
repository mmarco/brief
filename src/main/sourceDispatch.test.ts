import { join } from 'node:path';
/**
 * runSourceSpec (task 11.6): every BackfillSpec kind reaches its own driver
 * with the same arguments whether the worker or main's in-process arm runs it.
 * Drivers and browser clients are mocked; each records what it was handed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackfillSpec } from './workers/backfill-protocol';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import type { SourceDispatchEnv } from './sourceDispatch';

const calls = vi.hoisted(() => [] as Array<{ driver: string; args: unknown[] }>);
/** The error that the next driver call throws, once. */
const driverError = vi.hoisted(() => ({ next: null as Error | null }));
/** When set, each driver commits this many batch pages (the first restates its checkpoint) before it returns. */
const commitPages = vi.hoisted(() => ({ count: 0 }));
const record =
  (driver: string) =>
  async (...args: unknown[]) => {
    calls.push({ driver, args });
    if (driverError.next) {
      const error = driverError.next;
      driverError.next = null;
      throw error;
    }
    const options = args.at(-1) as
      { signal?: AbortSignal; afterAccept?: (e: unknown, committed: boolean) => Promise<void> } | undefined;
    for (let i = 0; i < commitPages.count; i++) {
      // A driver ends at its next request when its signal aborted.
      options?.signal?.throwIfAborted();
      await options?.afterAccept?.({ type: 'batch', terminal: false, mutations: [] }, true);
    }
    options?.signal?.throwIfAborted();
    return { contentSeen: 1 };
  };
vi.mock('./appleNotesSourceDriver.js', () => ({
  runAppleNotesSource: (...a: unknown[]) => record('apple-notes')(...a),
}));
vi.mock('./appleContactsSourceDriver.js', () => ({
  runAppleContactsSource: (...a: unknown[]) => record('apple-contacts')(...a),
}));
vi.mock('./appleMailSourceDriver.js', () => ({ runAppleMailSource: (...a: unknown[]) => record('apple-mail')(...a) }));
vi.mock('./gmailSourceDriver.js', () => ({ runGmailSource: (...a: unknown[]) => record('gmail')(...a) }));
vi.mock('./googleCalendarSourceDriver.js', () => ({
  runGoogleCalendarSource: (...a: unknown[]) => record('google-calendar')(...a),
}));
vi.mock('./googleContactsSourceDriver.js', () => ({
  runGoogleContactsSource: (...a: unknown[]) => record('google-contacts')(...a),
}));
vi.mock('./googleDriveSourceDriver.js', () => ({
  runGoogleDriveSource: (...a: unknown[]) => record('google-drive')(...a),
}));
vi.mock('./appleCalendarSourceDriver.js', () => ({
  runAppleCalendarSource: (...a: unknown[]) => record('apple-calendar')(...a),
}));
vi.mock('./imessageSourceDriver.js', () => ({ runImessageSpec: (...a: unknown[]) => record('imessage')(...a) }));
vi.mock('./whatsappSourceDriver.js', () => ({ runWhatsappSpec: (...a: unknown[]) => record('whatsapp')(...a) }));
vi.mock('./slackSourceDriver.js', () => ({ runSlackSpec: (...a: unknown[]) => record('slack')(...a) }));
vi.mock('./outlookMailSourceDriver.js', () => ({
  runOutlookMailSource: (...a: unknown[]) => record('outlook-mail')(...a),
}));
vi.mock('./obsidianSourceDriver.js', () => ({
  runObsidianSource: (...a: unknown[]) => record('obsidian')(...a),
  runObsidianRelabel: (...a: unknown[]) => record('obsidian-relabel')(...a),
}));
// The browser path (add-browser-session-sources task 4.5): the lease and the browser client are recorded.
const leases = vi.hoisted(() => [] as unknown[]);
/** When set, main asks the lease to yield as soon as it is granted (D3). */
const yieldOnGrant = vi.hoisted(() => ({ on: false }));
const browserClients = vi.hoisted(() => [] as Array<{ page: unknown; options: Record<string, unknown> }>);
vi.mock('./workers/browserLeaseClient.js', async (importOriginal) => ({
  runYieldingBrowserWork: (await importOriginal<typeof import('./workers/browserLeaseClient.js')>())
    .runYieldingBrowserWork,
  withWorkerAccountPage: async (
    spec: unknown,
    run: (page: unknown) => Promise<unknown>,
    _signal: AbortSignal,
    o?: { onYield?: () => void },
  ) => {
    leases.push(spec);
    if (yieldOnGrant.on) o?.onYield?.();
    return run('fake-page');
  },
}));
vi.mock('../connectors/gmail/browser/client.js', () => ({
  createGmailBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    const client = { kind: 'gmail-browser-client' };
    browserClients.push({ page, options });
    return client;
  },
}));
vi.mock('../connectors/google-calendar/browser/client.js', () => ({
  createGoogleCalendarBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'google-calendar-browser-client' };
  },
}));
vi.mock('../connectors/google-contacts/browser/client.js', () => ({
  createGoogleContactsBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'google-contacts-browser-client' };
  },
}));
vi.mock('../connectors/google-drive/browser/client.js', () => ({
  createGoogleDriveBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'google-drive-browser-client' };
  },
}));
// A Slack run builds the workspace's page source for its account row (add-browser-session-sources task 17.6).
vi.mock('../db/slack/slackAccounts.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../db/slack/slackAccounts.js')>()),
  slackAccount: () => ({ team_id: 'T1', user_id: 'U1' }),
}));
vi.mock('../connectors/slack/browser/workspaceSource.js', () => ({
  createSlackBrowserWorkspaceSource: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'slack-browser-source' };
  },
  heldSlackWorkspace: () => ({}),
}));
// The removal of the earlier local Apple data is complete: an Apple run may import.
vi.mock('./browser-session/appleUpgrade.js', () => ({ appleImportAllowed: () => true }));
vi.mock('../connectors/apple-contacts/browser/client.js', () => ({
  createIcloudContactsBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'icloud-contacts-browser-client' };
  },
}));
vi.mock('../connectors/apple-calendar/browser/client.js', () => ({
  createIcloudCalendarBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'icloud-calendar-browser-client' };
  },
}));
vi.mock('../connectors/apple-mail/browser/client.js', () => ({
  createIcloudMailBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'icloud-mail-browser-client' };
  },
}));
vi.mock('../connectors/apple-notes/browser/client.js', () => ({
  createIcloudNotesBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'icloud-notes-browser-client' };
  },
}));
vi.mock('../connectors/outlook-mail/browser/client.js', () => ({
  createOutlookBrowserClient: (page: unknown, options: Record<string, unknown>) => {
    browserClients.push({ page, options });
    return { kind: 'owa' };
  },
}));

const { runSourceSpec, specChangesRecords, specPhase } = await import('./sourceDispatch');
const { GmailReadHeldError, holdGmailReads, releaseGmailReads } = await import('../shared/node/gmailReadHold');

const db = {} as never;
const DB_PATH = '/profile/brief.db';
const account = { id: 'acct', key: 'k', generation: 3 };
/** The Google account's page in the one Brief-owned Chrome: every Google source runs on it. */
const GOOGLE_BROWSER = {
  endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
  account: { provider: 'google' as const, accountKey: 'k' },
  origins: {
    signIn: 'http://signin.google.localhost:9',
    app: { mail: 'http://mail.google.localhost:9' },
    siteDataDomains: [],
  },
};
/** The Apple Account's page in the one Brief-owned Chrome: Apple Notes, Contacts and Calendar run on it. */
const APPLE_BROWSER = {
  endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
  account: { provider: 'apple' as const, accountKey: 'me@icloud.example' },
  origins: PROVIDER_ORIGINS.apple,
};
const SPECS: Record<BackfillSpec['kind'], BackfillSpec> = {
  'apple-notes': {
    kind: 'apple-notes',
    sourceModel: { activate: false, controlGeneration: 1 },
    browser: APPLE_BROWSER,
  },
  'apple-mail': {
    kind: 'apple-mail',
    workDomains: [],
    sourceModel: { activate: false, controlGeneration: 1 },
    browser: APPLE_BROWSER,
  },
  'apple-contacts': {
    kind: 'apple-contacts',
    sourceModel: { accountId: 'acct', generation: 3 },
    browser: APPLE_BROWSER,
  },
  'apple-calendar': { kind: 'apple-calendar', sourceAccount: { ...account, label: null }, browser: APPLE_BROWSER },
  imessage: {
    kind: 'imessage',
    sourceAccount: account,
    binaryPath: '/imsg',
    chatDbPath: '/chat.db',
    attachmentsRoot: '/att',
    step: 'messages',
  },
  'google-calendar': { kind: 'google-calendar', sourceAccount: account, workDomains: [], browser: GOOGLE_BROWSER },
  'google-contacts': { kind: 'google-contacts', sourceAccount: account, browser: GOOGLE_BROWSER },
  'google-drive': { kind: 'google-drive', sourceAccount: account, browser: GOOGLE_BROWSER },
  gmail: { kind: 'gmail', sourceAccount: account, workDomains: [], browser: GOOGLE_BROWSER },
  whatsapp: {
    kind: 'whatsapp',
    sourceAccount: account,
    storeDir: '/store',
    storeEpoch: 'e',
    ownJid: '1@s.whatsapp.net',
    backfillDays: 365,
    step: 'messages',
    browser: {
      endpoint: '',
      account: { provider: 'whatsapp', accountKey: account.key },
      origins: PROVIDER_ORIGINS.whatsapp,
    },
  },
  obsidian: { kind: 'obsidian', sourceAccount: account },
  slack: {
    kind: 'slack',
    sourceAccount: account,
    storeDir: '/store',
    storeEpoch: 'e',
    step: 'check',
    browser: { endpoint: '', account: { provider: 'slack', accountKey: account.key }, origins: PROVIDER_ORIGINS.slack },
  },
  'outlook-mail': {
    kind: 'outlook-mail',
    sourceAccount: account,
    address: 'me@example.test',
    workDomains: [],
    browser: {
      endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
      account: { provider: 'microsoft', accountKey: 'k' },
      origins: { signIn: 'http://signin.microsoft.localhost:9', app: {}, siteDataDomains: [] },
    },
  },
};

function env(overrides: Partial<SourceDispatchEnv> = {}): SourceDispatchEnv {
  return {
    signal: new AbortController().signal,
    phoneRegion: 'US',
    log: () => undefined,
    ...overrides,
  };
}

beforeEach(() => {
  calls.length = 0;
  leases.length = 0;
  browserClients.length = 0;
});

describe('runSourceSpec', () => {
  it.each(Object.keys(SPECS))('%s runs its own driver on the given database', async (kind) => {
    const outcome = await runSourceSpec(
      db,
      DB_PATH,
      SPECS[kind as BackfillSpec['kind']],
      env({ maxCommittedPages: 5 }),
    );
    expect(outcome).toEqual({ type: 'backfill', result: { contentSeen: 1 } });
    expect(calls.map((c) => c.driver)).toEqual([kind]);
    expect(calls[0]!.args).toContain(db);
  });

  it('stores private copies next to the database, per source', async () => {
    for (const kind of ['gmail', 'apple-mail', 'imessage', 'whatsapp'] as const) {
      calls.length = 0;
      await runSourceSpec(db, DB_PATH, SPECS[kind], env());
      expect(JSON.stringify(calls[0]!.args), kind).toContain(
        JSON.stringify(join('/profile', 'source-files', kind)).slice(1, -1),
      );
    }
  });

  // D10: compose takes precedence over acquisition; a held run ends (the driver yields), it does not wait.
  it("a Gmail run's page reads are refused with GmailReadHeldError while its account is held; another account's are not", async () => {
    type Gate = { beforeRequest?: () => void };
    await runSourceSpec(db, DB_PATH, SPECS.gmail, env());
    await runSourceSpec(
      db,
      DB_PATH,
      { ...SPECS.gmail, sourceAccount: { ...account, id: 'other' } } as BackfillSpec,
      env(),
    );
    const [own, other] = browserClients.map((c) => (c.options as Gate).beforeRequest);
    expect(own).toBeTypeOf('function');
    expect(() => own!()).not.toThrow();
    holdGmailReads(account.id, Date.now() + 60_000);
    try {
      expect(() => own!()).toThrow(GmailReadHeldError);
      expect(() => other!()).not.toThrow();
    } finally {
      releaseGmailReads(account.id);
    }
    expect(() => own!()).not.toThrow();
  });

  describe('the exact options each driver receives', () => {
    const signal = new AbortController().signal;
    const afterAccept = vi.fn(async (): Promise<void> => undefined);
    const withRun = (): SourceDispatchEnv => env({ signal, maxCommittedPages: 7, afterAccept, phoneRegion: 'GB' });
    const common = { signal, maxCommittedPages: 7, afterAccept };
    /**
     * A browser run gives its driver the run's own signal, and an afterAccept that counts committed pages for a yield
     * (D3) and then calls the caller's.
     */
    async function expectBrowserRun(opts: Record<string, unknown>): Promise<void> {
      expect(opts.signal).toBeInstanceOf(AbortSignal);
      expect(opts.signal).not.toBe(signal);
      afterAccept.mockClear();
      const accept = opts.afterAccept as (envelope: unknown, committed: boolean) => Promise<void>;
      await accept({ type: 'batch', terminal: false, mutations: [] }, true);
      expect(afterAccept).toHaveBeenCalledOnce();
    }
    /** The options object of the one driver call (its position differs per driver). */
    async function optionsFor(
      spec: BackfillSpec,
      position: number,
      e: SourceDispatchEnv = withRun(),
    ): Promise<Record<string, unknown>> {
      calls.length = 0;
      await runSourceSpec(db, DB_PATH, spec, e);
      expect(calls).toHaveLength(1);
      return calls[0]!.args[position] as Record<string, unknown>;
    }
    const root = (source: string) => join('/profile', 'source-files', source);

    it("apple-notes: the iCloud client on the Apple Account's page, source model, signal and budget", async () => {
      const opts = await optionsFor(SPECS['apple-notes'], 1);
      expect(opts).toMatchObject({
        activate: false,
        controlGeneration: 1,
        client: { kind: 'icloud-notes-browser-client' },
        maxCommittedPages: 7,
      });
      await expectBrowserRun(opts);
      expect(leases).toEqual([APPLE_BROWSER]);
      expect(browserClients).toEqual([
        {
          page: 'fake-page',
          options: expect.objectContaining({ origins: APPLE_BROWSER.origins, account: 'me@icloud.example' }),
        },
      ]);
    });

    it("apple-contacts: the iCloud client on the Apple Account's page, phone region, signal and budget", async () => {
      const opts = await optionsFor(SPECS['apple-contacts'], 1);
      expect(opts).toMatchObject({
        accountId: 'acct',
        generation: 3,
        client: { kind: 'icloud-contacts-browser-client' },
        phoneRegion: 'GB',
        maxCommittedPages: 7,
      });
      await expectBrowserRun(opts);
      expect(leases).toEqual([APPLE_BROWSER]);
      expect(browserClients).toEqual([
        {
          page: 'fake-page',
          options: expect.objectContaining({ origins: APPLE_BROWSER.origins, account: 'me@icloud.example' }),
        },
      ]);
    });

    it("apple-mail: the iCloud client on the Apple Account's page, 365 days by default or the chosen window, work domains, files root, budget", async () => {
      const spec = {
        ...SPECS['apple-mail'],
        workDomains: ['acme.com'],
        sourceModel: { activate: true, controlGeneration: 4, step: 'files', maxFileJobs: 2 },
      } as BackfillSpec;
      const opts = await optionsFor(spec, 1);
      expect(opts).toMatchObject({
        client: { kind: 'icloud-mail-browser-client' },
        activate: true,
        controlGeneration: 4,
        step: 'files',
        maxFileJobs: 2,
        days: 365,
        workDomains: ['acme.com'],
        filesRoot: root('apple-mail'),
        maxCommittedPages: 7,
      });
      await expectBrowserRun(opts);
      expect(leases).toEqual([APPLE_BROWSER]);
      expect(browserClients).toEqual([
        {
          page: 'fake-page',
          options: expect.objectContaining({ origins: APPLE_BROWSER.origins, account: 'me@icloud.example' }),
        },
      ]);
      expect(await optionsFor({ ...spec, backfillDays: 90 } as BackfillSpec, 1)).toMatchObject({ days: 90 });
    });

    it('gmail: work domains, files root, budget; days, step and maxFileJobs only when given', async () => {
      const bare = await optionsFor({ ...SPECS.gmail, workDomains: ['acme.com'] } as BackfillSpec, 3);
      expect(bare).toMatchObject({ workDomains: ['acme.com'], filesRoot: root('gmail'), maxCommittedPages: 7 });
      await expectBrowserRun(bare);
      for (const key of ['days', 'step', 'maxFileJobs']) expect(bare, key).not.toHaveProperty(key);
      expect(calls[0]!.args[2]).toBe(account);
      const full = await optionsFor(
        { ...SPECS.gmail, backfillDays: 30, step: 'files', maxFileJobs: 4 } as BackfillSpec,
        3,
      );
      expect(full).toMatchObject({ days: 30, step: 'files', maxFileJobs: 4, maxCommittedPages: 7 });
    });

    it('google-calendar: work domains, signal, log and budget', async () => {
      const log = vi.fn();
      const opts = await optionsFor(
        { ...SPECS['google-calendar'], workDomains: ['acme.com'] } as BackfillSpec,
        3,
        env({ signal, maxCommittedPages: 7, afterAccept, log }),
      );
      expect(opts).toMatchObject({ workDomains: ['acme.com'], log, maxCommittedPages: 7 });
      await expectBrowserRun(opts);
      expect(calls[0]!.args[2]).toBe(account);
    });

    it('google-contacts: phone region, budget; forceFull only when asked', async () => {
      const opts = await optionsFor(SPECS['google-contacts'], 3);
      expect(opts).toMatchObject({ phoneRegion: 'GB', maxCommittedPages: 7 });
      await expectBrowserRun(opts);
      expect(opts).not.toHaveProperty('forceFull');
      expect(await optionsFor({ ...SPECS['google-contacts'], forceFull: true } as BackfillSpec, 3)).toMatchObject({
        forceFull: true,
        maxCommittedPages: 7,
      });
    });

    it("apple-calendar: the iCloud client on the Apple Account's page, work domains ?? [], selfEmail ?? null, log and budget", async () => {
      const log = vi.fn();
      const e = (): SourceDispatchEnv => env({ signal, maxCommittedPages: 7, afterAccept, log });
      const bare = await optionsFor(SPECS['apple-calendar'], 2, e());
      expect(bare).toMatchObject({
        client: { kind: 'icloud-calendar-browser-client' },
        workDomains: [],
        selfEmail: null,
        log,
        maxCommittedPages: 7,
      });
      await expectBrowserRun(bare);
      expect(calls[0]!.args[1]).toEqual({ ...account, label: null });
      expect(leases).toEqual([APPLE_BROWSER]);
      expect(browserClients).toEqual([
        {
          page: 'fake-page',
          options: expect.objectContaining({ origins: APPLE_BROWSER.origins, account: 'me@icloud.example' }),
        },
      ]);
      const given = await optionsFor(
        { ...SPECS['apple-calendar'], workDomains: ['acme.com'], selfEmail: 'me@acme.com' } as BackfillSpec,
        2,
        e(),
      );
      expect(given).toMatchObject({ workDomains: ['acme.com'], selfEmail: 'me@acme.com', maxCommittedPages: 7 });
    });

    it('imessage: the spec itself, region, files root, signal and budget', async () => {
      const opts = await optionsFor(SPECS.imessage, 2);
      expect(calls[0]!.args[1]).toBe(SPECS.imessage);
      expect(opts).toMatchObject({ region: 'GB', filesRoot: root('imessage'), ...common });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
    });

    it('no budget and no afterAccept pass nothing, rather than undefined keys', async () => {
      for (const [kind, position] of [['imessage', 2]] as const) {
        const opts = await optionsFor(SPECS[kind], position, env({ signal }));
        expect(opts, kind).not.toHaveProperty('maxCommittedPages');
        expect(opts, kind).not.toHaveProperty('afterAccept');
        expect(opts.signal, kind).toBe(signal);
      }
      // A browser run always counts its committed pages, so only the budget is absent.
      for (const kind of ['gmail', 'google-calendar', 'google-contacts'] as const)
        expect(await optionsFor(SPECS[kind], 3, env({ signal })), kind).not.toHaveProperty('maxCommittedPages');
      for (const kind of ['apple-mail', 'apple-notes'] as const)
        expect(await optionsFor(SPECS[kind], 1, env({ signal })), kind).not.toHaveProperty('maxCommittedPages');
    });
  });

  it('names file batches and the runs that can change records', () => {
    const files = (spec: BackfillSpec) => [specPhase(spec), specChangesRecords(spec)];
    expect(files({ ...SPECS.gmail, step: 'files' } as BackfillSpec)).toEqual(['files', true]);
    expect(
      files({
        ...SPECS['apple-mail'],
        sourceModel: { activate: false, controlGeneration: 1, step: 'files' },
      } as BackfillSpec),
    ).toEqual(['files', true]);
    expect(files({ ...SPECS.imessage, step: 'files' } as BackfillSpec)).toEqual(['files', false]);
    for (const spec of Object.values(SPECS)) expect(files(spec), spec.kind).toEqual(['metadata', true]);
  });
});

describe('obsidian', () => {
  it("runs a check by default and the relabel pass when asked, for the spec's account", async () => {
    calls.length = 0;
    await runSourceSpec(db, DB_PATH, SPECS.obsidian, env({ maxCommittedPages: 5 }));
    await runSourceSpec(db, DB_PATH, { kind: 'obsidian', sourceAccount: account, step: 'relabel' }, env());
    expect(calls.map((c) => [c.driver, (c.args[1] as { accountId: string }).accountId])).toEqual([
      ['obsidian', 'acct'],
      ['obsidian-relabel', 'acct'],
    ]);
    expect(calls[0]!.args[1]).toMatchObject({ maxCommittedPages: 5 });
  });
});

describe('Gmail browser path (add-browser-session-sources task 4.5)', () => {
  const browser = {
    endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
    account: { provider: 'google' as const, accountKey: 'k' },
    origins: {
      signIn: 'http://signin.google.localhost:9',
      app: { mail: 'http://mail.google.localhost:9' },
      siteDataDomains: [],
    },
  };
  it('a spec with browser selects the browser client inside the account page lease', async () => {
    await runSourceSpec(
      db,
      DB_PATH,
      { kind: 'gmail', sourceAccount: account, workDomains: ['acme.com'], step: 'metadata', browser } as BackfillSpec,
      env(),
    );
    expect(leases).toEqual([browser]);
    expect(browserClients).toHaveLength(1);
    expect(browserClients[0]!.page).toBe('fake-page');
    expect(browserClients[0]!.options).toMatchObject({ origins: browser.origins, account: 'k' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[1]).toEqual({ kind: 'gmail-browser-client' });
    expect(calls[0]!.args[3]).toMatchObject({ workDomains: ['acme.com'], step: 'metadata' });
  });
});

describe('Google Calendar browser path (add-browser-session-sources task 6.1)', () => {
  const browser = {
    endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
    account: { provider: 'google' as const, accountKey: 'k' },
    origins: {
      signIn: 'http://signin.google.localhost:9',
      app: { calendar: 'http://calendar.google.localhost:9' },
      siteDataDomains: [],
    },
  };
  it('a spec with browser selects the browser client inside the account page lease, with no token', async () => {
    await runSourceSpec(
      db,
      DB_PATH,
      { kind: 'google-calendar', sourceAccount: account, workDomains: ['acme.com'], browser } as BackfillSpec,
      env(),
    );
    expect(leases).toEqual([browser]);
    expect(browserClients).toHaveLength(1);
    expect(browserClients[0]!.page).toBe('fake-page');
    expect(browserClients[0]!.options).toMatchObject({ origins: browser.origins, account: 'k' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.args[1]).toEqual({ kind: 'google-calendar-browser-client' });
    expect(calls[0]!.args[3]).toMatchObject({ workDomains: ['acme.com'] });
  });
  it('a Contacts spec with browser selects the Contacts browser client and keeps forceFull (task 6.2)', async () => {
    await runSourceSpec(
      db,
      DB_PATH,
      { kind: 'google-contacts', sourceAccount: account, forceFull: true, browser } as BackfillSpec,
      env(),
    );
    expect(leases).toEqual([browser]);
    expect(browserClients[0]!.options).toMatchObject({ origins: browser.origins, account: 'k' });
    expect(calls[0]!.args[1]).toEqual({ kind: 'google-contacts-browser-client' });
    expect(calls[0]!.args[3]).toMatchObject({ forceFull: true, phoneRegion: expect.any(String) });
  });
  it('a browser run whose lease a sign-in asks for ends as yielded at its first committed page and keeps the outer signal (D3)', async () => {
    yieldOnGrant.on = true;
    // 3 pages: the restated checkpoint, then 2 pages. The run ends at the first page of progress, before the third.
    commitPages.count = 3;
    const before = calls.length;
    try {
      const outer = env();
      const result = await runSourceSpec(
        db,
        DB_PATH,
        { kind: 'google-drive', sourceAccount: account, browser } as BackfillSpec,
        outer,
      );
      expect(result).toMatchObject({
        type: 'backfill',
        result: {
          yielded: true,
          accountOutcomes: [{ accountId: account.id, generation: account.generation, state: 'yielded' }],
        },
      });
      expect(outer.signal.aborted).toBe(false);
      expect(calls.length - before).toBe(1);
    } finally {
      yieldOnGrant.on = false;
      commitPages.count = 0;
    }
  });

  // Value: protects=a waiting WhatsApp write ends a history turn at its next chat (owner decision 2026-12-08);
  // fails_when=the WhatsApp driver cannot tell that its lease was asked to yield; why_new=only a committed page ended
  // a run that was asked
  it('a WhatsApp run tells its driver that its lease was asked to yield', async () => {
    const before = calls.length;
    await runSourceSpec(db, DB_PATH, SPECS.whatsapp, env());
    const quiet = calls[before]!.args.at(-1) as { yieldAsked?: () => boolean };
    expect(quiet.yieldAsked?.()).toBe(false);
    yieldOnGrant.on = true;
    try {
      await runSourceSpec(db, DB_PATH, SPECS.whatsapp, env());
      const asked = calls.at(-1)!.args.at(-1) as { yieldAsked?: () => boolean };
      expect(asked.yieldAsked?.()).toBe(true);
    } finally {
      yieldOnGrant.on = false;
    }
  });

  it('a browser run that stops for a changed web app logs its code label, and no page text', async () => {
    const { BrowserNeedsUpdateError } = await import('../shared/node/browser-session/errors');
    driverError.next = new BrowserNeedsUpdateError('google-drive.files');
    const lines: string[] = [];
    await expect(
      runSourceSpec(
        db,
        DB_PATH,
        { kind: 'google-drive', sourceAccount: account, browser } as BackfillSpec,
        env({ log: (line) => lines.push(line) }),
      ),
    ).rejects.toMatchObject({ code: 'source-needs-update' });
    expect(lines).toEqual(['[google-drive] browser run stopped: source-needs-update google-drive.files']);
  });

  it('a Drive spec with browser selects the Drive browser client (task 6.3)', async () => {
    await runSourceSpec(db, DB_PATH, { kind: 'google-drive', sourceAccount: account, browser } as BackfillSpec, env());
    expect(leases).toEqual([browser]);
    expect(browserClients[0]!.options).toMatchObject({ origins: browser.origins, account: 'k' });
    expect(calls[0]!.args[1]).toEqual({ kind: 'google-drive-browser-client' });
  });
});

describe('Outlook Mail browser path (add-browser-session-sources task 7.4)', () => {
  const browser = {
    endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
    account: { provider: 'microsoft' as const, accountKey: '11111111-1111-1111-1111-111111111111:me@contoso.com' },
    origins: {
      signIn: 'http://signin.microsoft.localhost:9',
      app: { mail: 'http://mail.microsoft.localhost:9' },
      siteDataDomains: [],
    },
  };
  it('runs the browser client inside the account page lease, with no token', async () => {
    await runSourceSpec(
      db,
      DB_PATH,
      {
        kind: 'outlook-mail',
        sourceAccount: account,
        address: 'me@contoso.com',
        workDomains: [],
        step: 'metadata',
        browser,
      } as BackfillSpec,
      env(),
    );
    expect(leases).toEqual([browser]);
    expect(browserClients).toHaveLength(1);
    expect(browserClients[0]!.options).toMatchObject({ origins: browser.origins, account: 'me@contoso.com' });
    expect(calls.map((c) => c.driver)).toEqual(['outlook-mail']);
    expect(calls[0]!.args[1]).toEqual({ kind: 'owa' });
    expect(calls[0]!.args[3]).toMatchObject({ address: 'me@contoso.com', step: 'metadata' });
  });
  it('passes the window, the files step and the work domains to the driver', async () => {
    await runSourceSpec(
      db,
      DB_PATH,
      {
        kind: 'outlook-mail',
        sourceAccount: account,
        address: 'me@contoso.com',
        workDomains: ['contoso.example'],
        backfillDays: 90,
        step: 'files',
        maxFileJobs: 1,
        browser,
      },
      env({ maxCommittedPages: 5 }),
    );
    const [givenDb, , givenAccount, options] = calls[0]!.args as [unknown, unknown, unknown, Record<string, unknown>];
    expect(givenDb).toBe(db);
    expect(givenAccount).toBe(account);
    expect(options).toMatchObject({
      address: 'me@contoso.com',
      workDomains: ['contoso.example'],
      filesRoot: join('/profile', 'source-files', 'outlook-mail'),
      maxCommittedPages: 5,
      days: 90,
      step: 'files',
      maxFileJobs: 1,
    });
  });
});
