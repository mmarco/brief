import { join } from 'node:path';
/**
 * runSourceSpec (task 11.6): every BackfillSpec kind reaches its own driver
 * with the same arguments whether the worker or main's in-process arm runs it.
 * Drivers and API clients are mocked; each records what it was handed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackfillSpec } from './workers/backfill-protocol';
import type { SourceDispatchEnv } from './sourceDispatch';

const calls = vi.hoisted(() => [] as Array<{ driver: string; args: unknown[] }>);
const clients = vi.hoisted(
  () => [] as Array<{ client: string; options: { onTokens?: (tokens: unknown) => void; fetchImpl?: unknown } }>,
);
const record =
  (driver: string) =>
  (...args: unknown[]) => {
    calls.push({ driver, args });
    return Promise.resolve({ contentSeen: 1 });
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
const fakeClient = (client: string) =>
  class {
    constructor(options: never) {
      clients.push({ client, options });
    }
  };
vi.mock('../connectors/gmail/gog-client.js', () => ({ GogGmailClient: fakeClient('gmail') }));
vi.mock('../connectors/google-calendar/api-client.js', () => ({ GoogleCalendarClient: fakeClient('google-calendar') }));
vi.mock('../connectors/google-contacts/api-client.js', () => ({ GoogleContactsClient: fakeClient('google-contacts') }));
vi.mock('../connectors/google-drive/api-client.js', () => ({ GoogleDriveClient: fakeClient('google-drive') }));

const { runSourceSpec, specChangesRecords, specPhase } = await import('./sourceDispatch');
const { GmailReadHeldError, holdGmailReads, releaseGmailReads } = await import('../shared/node/gmailReadHold');
const { installDevFixtures } = await import('./devFixturePort');
const { createDevFixtures } = await import('./devFixtures');

const db = {} as never;
const DB_PATH = '/profile/brief.db';
const account = { id: 'acct', key: 'k', generation: 3 };
const google = {
  credentials: { clientId: 'c', clientSecret: 's' },
  tokens: { accessToken: 'a', refreshToken: 'r', expiresAtMs: 0, refreshTokenExpiresAtMs: null } as never,
};
const SPECS: Record<BackfillSpec['kind'], BackfillSpec> = {
  'apple-notes': { kind: 'apple-notes', noteStorePath: '/n', sourceModel: { activate: false, controlGeneration: 1 } },
  'apple-mail': {
    kind: 'apple-mail',
    mailIndexPath: '/m',
    workDomains: [],
    sourceModel: { activate: false, controlGeneration: 1 },
  },
  'apple-contacts': { kind: 'apple-contacts', sourceModel: { accountId: 'acct', generation: 3, fixture: false } },
  'apple-calendar': { kind: 'apple-calendar', sourceAccount: { ...account, label: null } },
  'apple-calendar-accounts': { kind: 'apple-calendar-accounts' },
  imessage: {
    kind: 'imessage',
    sourceAccount: account,
    binaryPath: '/imsg',
    chatDbPath: '/chat.db',
    attachmentsRoot: '/att',
    step: 'messages',
  },
  'google-calendar': { kind: 'google-calendar', sourceAccount: account, workDomains: [], ...google },
  'google-contacts': { kind: 'google-contacts', sourceAccount: account, ...google },
  'google-drive': { kind: 'google-drive', sourceAccount: account, ...google },
  gmail: { kind: 'gmail', sourceAccount: account, gogBinaryPath: '/gog', gogHome: '/home', workDomains: [], ...google },
  whatsapp: {
    kind: 'whatsapp',
    sourceAccount: account,
    binaryPath: '/wacli',
    storeDir: '/store',
    storeEpoch: 'e',
    ownJid: '1@s.whatsapp.net',
    backfillDays: 365,
    step: 'messages',
  },
  obsidian: { kind: 'obsidian', sourceAccount: account },
  slack: {
    kind: 'slack',
    sourceAccount: account,
    binaryPath: '/slacrawl',
    storeDir: '/store',
    storeEpoch: 'e',
    session: { token: 'xoxc-t', cookie: 'xoxd-c' },
    step: 'check',
  },
  'outlook-mail': {
    kind: 'outlook-mail',
    sourceAccount: account,
    address: 'me@example.test',
    accessToken: 'a',
    expiresAtMs: 0,
    workDomains: [],
  },
};

const calendarNative = (status = 'fullAccess') => ({
  getAuthStatus: () => status,
  listCalendars: () => [
    { accountIdentifier: 'icloud', accountTitle: 'iCloud' },
    { accountIdentifier: 'icloud', accountTitle: 'iCloud' },
    { accountIdentifier: 'work', accountTitle: 'Work' },
    { accountIdentifier: '', accountTitle: 'orphan' },
  ],
});
let tokens: unknown[][];
function env(overrides: Partial<SourceDispatchEnv> = {}): SourceDispatchEnv {
  return {
    signal: new AbortController().signal,
    phoneRegion: 'US',
    onTokens: (...args) => {
      tokens.push(args);
    },
    fetchFor: () => fetch,
    loadCalendarNative: () => calendarNative() as never,
    loadContactsNative: () => ({ native: 'contacts' }) as never,
    log: () => undefined,
    ...overrides,
  };
}

beforeEach(() => {
  calls.length = 0;
  clients.length = 0;
  tokens = [];
  installDevFixtures(null);
});

describe('runSourceSpec', () => {
  it.each(Object.keys(SPECS).filter((k) => k !== 'apple-calendar-accounts'))(
    '%s runs its own driver on the given database',
    async (kind) => {
      const outcome = await runSourceSpec(
        db,
        DB_PATH,
        SPECS[kind as BackfillSpec['kind']],
        env({ maxCommittedPages: 5 }),
      );
      expect(outcome).toEqual({ type: 'backfill', result: { contentSeen: 1 } });
      expect(calls.map((c) => c.driver)).toEqual([kind]);
      expect(calls[0]!.args).toContain(db);
    },
  );

  it('runs an Outlook Mail spec over a Graph client holding its access token, the fixture fetch in a fixture run', async () => {
    installDevFixtures(createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv));
    const spec: BackfillSpec = {
      kind: 'outlook-mail',
      sourceAccount: account,
      address: 'fixture-user@outlook.com',
      fixture: true,
      accessToken: 'fixture-at:fixture-user@outlook.com',
      expiresAtMs: Date.now() + 3_600_000,
      workDomains: ['contoso.example'],
      backfillDays: 90,
      step: 'files',
      maxFileJobs: 1,
    };
    await runSourceSpec(db, DB_PATH, spec, env({ maxCommittedPages: 5 }));
    expect(calls.map((c) => c.driver)).toEqual(['outlook-mail']);
    const [givenDb, graph, givenAccount, options] = calls[0]!.args as [
      unknown,
      { me(): Promise<{ userPrincipalName: string }> },
      unknown,
      Record<string, unknown>,
    ];
    expect(givenDb).toBe(db);
    expect(givenAccount).toBe(account);
    expect(options).toMatchObject({
      address: 'fixture-user@outlook.com',
      workDomains: ['contoso.example'],
      filesRoot: join('/profile', 'source-files', 'outlook-mail'),
      maxCommittedPages: 5,
      days: 90,
      step: 'files',
      maxFileJobs: 1,
    });
    // The client reaches the fixture mailbox with the spec's token.
    await expect(graph.me()).resolves.toMatchObject({ userPrincipalName: 'fixture-user@outlook.com' });
  });

  // Value: protects=a real Outlook Mail run's Graph requests reach the dev request log a real-account check counts
  // (add-microsoft-outlook-mail 12.3); fails_when=the real run uses a fetch env did not name for outlook-mail;
  // why_new=Outlook joins the counted sources; seam=env.fetchFor
  it('a real Outlook Mail run sends its Graph requests through the fetch env names for it', async () => {
    const counted = vi.fn(
      async () => new Response(JSON.stringify({ id: 'u', userPrincipalName: 'me@example.test', proxyAddresses: [] })),
    ) as unknown as typeof fetch;
    const fetchFor = vi.fn(() => counted);
    await runSourceSpec(
      db,
      DB_PATH,
      { ...SPECS['outlook-mail'], expiresAtMs: Date.now() + 3_600_000 } as BackfillSpec,
      env({ fetchFor }),
    );
    expect(fetchFor.mock.calls).toEqual([['outlook-mail']]);
    const graph = calls[0]!.args[1] as { me(): Promise<unknown> };
    await graph.me();
    expect(counted).toHaveBeenCalledOnce();
  });

  it('an Outlook Mail fixture spec fails in a process that has no dev fixtures installed', async () => {
    await expect(
      runSourceSpec(db, DB_PATH, { ...SPECS['outlook-mail'], fixture: true } as BackfillSpec, env()),
    ).rejects.toThrow('dev-fixtures-unavailable');
    expect(calls).toEqual([]);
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

  it('discovers calendar accounts grouped by owner, metadata only', async () => {
    await expect(runSourceSpec(db, DB_PATH, SPECS['apple-calendar-accounts'], env())).resolves.toEqual({
      type: 'calendar-accounts',
      status: 'fullAccess',
      accounts: [
        { sourceIdentifier: 'icloud', title: 'iCloud', calendars: 2 },
        { sourceIdentifier: 'work', title: 'Work', calendars: 1 },
      ],
    });
    await expect(
      runSourceSpec(
        db,
        DB_PATH,
        SPECS['apple-calendar-accounts'],
        env({ loadCalendarNative: () => calendarNative('denied') as never }),
      ),
    ).resolves.toEqual({ type: 'calendar-accounts', status: 'denied', accounts: [] });
    expect(calls).toEqual([]);
  });

  it('a calendar binding that will not load is its own error, not an empty calendar', async () => {
    const broken = env({
      loadCalendarNative: () => {
        throw new Error('dlopen failed');
      },
    });
    for (const kind of ['apple-calendar', 'apple-calendar-accounts'] as const)
      await expect(runSourceSpec(db, DB_PATH, SPECS[kind], broken)).rejects.toMatchObject({
        code: 'apple-calendar-binding-unavailable',
      });
    expect(calls).toEqual([]);
  });

  it('a refreshed Google token goes to env.onTokens with its source, account and basis, never to disk here', async () => {
    for (const kind of ['gmail', 'google-calendar', 'google-contacts'] as const)
      await runSourceSpec(db, DB_PATH, SPECS[kind], env());
    for (const { client, options } of clients) options.onTokens!({ accessToken: `new-${client}` });
    expect(tokens.map(([source, acct]) => [source, acct])).toEqual([
      ['gmail', account],
      ['google-calendar', account],
      ['google-contacts', account],
    ]);
    expect(tokens.every(([, , basis]) => typeof basis === 'string' && basis.length > 0)).toBe(true);
  });

  // D10: compose takes precedence over acquisition; a held run ends (the driver yields), it does not wait.
  it("a Gmail run's gog spawns are refused with GmailReadHeldError while its account is held; another account's are not", async () => {
    type Gate = { beforeSpawn?: () => void };
    await runSourceSpec(db, DB_PATH, SPECS.gmail, env());
    await runSourceSpec(
      db,
      DB_PATH,
      { ...SPECS.gmail, sourceAccount: { ...account, id: 'other' } } as BackfillSpec,
      env(),
    );
    const [own, other] = clients.map((c) => (c.options as Gate).beforeSpawn);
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

  it('the Google API clients use the fetch env names for them', async () => {
    const counted = vi.fn() as unknown as typeof fetch;
    const fetchFor = vi.fn(() => counted);
    await runSourceSpec(db, DB_PATH, SPECS['google-calendar'], env({ fetchFor }));
    await runSourceSpec(db, DB_PATH, SPECS['google-contacts'], env({ fetchFor }));
    expect(fetchFor.mock.calls).toEqual([['google-calendar'], ['google-contacts']]);
    expect(clients.map((c) => c.options.fetchImpl)).toEqual([counted, counted]);
  });

  it('a fixture spec fails in a process that has no dev fixtures installed', async () => {
    installDevFixtures(null);
    const loadContactsNative = vi.fn();
    const spec: BackfillSpec = {
      kind: 'apple-contacts',
      sourceModel: { accountId: 'acct', generation: 3, fixture: true },
    };
    await expect(runSourceSpec(db, DB_PATH, spec, env({ loadContactsNative }))).rejects.toThrow(
      'dev-fixtures-unavailable',
    );
    expect(loadContactsNative).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('the Contacts fixture replaces the binding; a scenario shapes its snapshot', async () => {
    installDevFixtures(createDevFixtures({}));
    const loadContactsNative = vi.fn();
    const spec: BackfillSpec = {
      kind: 'apple-contacts',
      sourceModel: { accountId: 'acct', generation: 3, fixture: true, fixtureScenario: 'empty' },
    };
    await runSourceSpec(db, DB_PATH, spec, env({ loadContactsNative }));
    expect(loadContactsNative).not.toHaveBeenCalled();
    const { native } = calls[0]!.args[1] as {
      native: { fetchBoundedSnapshot(a: number, b: number): Promise<{ cards: unknown[] }> };
    };
    await expect(native.fetchBoundedSnapshot(10, 10)).resolves.toMatchObject({ cards: [], complete: true });
  });

  describe('the exact options each driver receives', () => {
    const signal = new AbortController().signal;
    const afterAccept = async (): Promise<void> => undefined;
    const withRun = (): SourceDispatchEnv => env({ signal, maxCommittedPages: 7, afterAccept, phoneRegion: 'GB' });
    const common = { signal, maxCommittedPages: 7, afterAccept };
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

    it('apple-notes: store path, source model, signal and budget', async () => {
      const opts = await optionsFor(SPECS['apple-notes'], 1);
      expect(opts).toMatchObject({ path: '/n', activate: false, controlGeneration: 1, ...common });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
    });

    it('apple-contacts: binding, phone region, signal and afterAccept (no page budget)', async () => {
      const opts = await optionsFor(SPECS['apple-contacts'], 1);
      expect(opts).toMatchObject({
        accountId: 'acct',
        generation: 3,
        fixture: false,
        native: { native: 'contacts' },
        phoneRegion: 'GB',
        signal,
        afterAccept,
      });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
      expect(opts).not.toHaveProperty('maxCommittedPages');
    });

    it('apple-mail: index path, 365 days by default or the chosen window, work domains, files root, budget', async () => {
      const spec = {
        ...SPECS['apple-mail'],
        workDomains: ['acme.com'],
        sourceModel: { activate: true, controlGeneration: 4, step: 'files', maxFileJobs: 2 },
      } as BackfillSpec;
      const opts = await optionsFor(spec, 1);
      expect(opts).toMatchObject({
        indexPath: '/m',
        activate: true,
        controlGeneration: 4,
        step: 'files',
        maxFileJobs: 2,
        days: 365,
        workDomains: ['acme.com'],
        filesRoot: root('apple-mail'),
        ...common,
      });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
      expect(await optionsFor({ ...spec, backfillDays: 90 } as BackfillSpec, 1)).toMatchObject({ days: 90 });
    });

    it('gmail: work domains, files root, budget; days, step and maxFileJobs only when given', async () => {
      const bare = await optionsFor({ ...SPECS.gmail, workDomains: ['acme.com'] } as BackfillSpec, 3);
      expect(bare).toMatchObject({ workDomains: ['acme.com'], filesRoot: root('gmail'), ...common });
      expect(bare.signal).toBe(signal);
      expect(bare.afterAccept).toBe(afterAccept);
      for (const key of ['days', 'step', 'maxFileJobs']) expect(bare, key).not.toHaveProperty(key);
      expect(calls[0]!.args[2]).toBe(account);
      const full = await optionsFor(
        { ...SPECS.gmail, backfillDays: 30, step: 'files', maxFileJobs: 4 } as BackfillSpec,
        3,
      );
      expect(full).toMatchObject({ days: 30, step: 'files', maxFileJobs: 4, ...common });
    });

    it('google-calendar: work domains, signal, log and budget', async () => {
      const log = vi.fn();
      const opts = await optionsFor(
        { ...SPECS['google-calendar'], workDomains: ['acme.com'] } as BackfillSpec,
        3,
        env({ signal, maxCommittedPages: 7, afterAccept, log }),
      );
      expect(opts).toMatchObject({ workDomains: ['acme.com'], log, ...common });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
      expect(calls[0]!.args[2]).toBe(account);
    });

    it('google-contacts: phone region, budget; forceFull only when asked', async () => {
      const opts = await optionsFor(SPECS['google-contacts'], 3);
      expect(opts).toMatchObject({ phoneRegion: 'GB', ...common });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
      expect(opts).not.toHaveProperty('forceFull');
      expect(await optionsFor({ ...SPECS['google-contacts'], forceFull: true } as BackfillSpec, 3)).toMatchObject({
        forceFull: true,
        ...common,
      });
    });

    it('apple-calendar: work domains ?? [], selfEmail ?? null, binding, log and budget', async () => {
      const native = calendarNative();
      const e = (): SourceDispatchEnv =>
        env({ signal, maxCommittedPages: 7, afterAccept, loadCalendarNative: () => native as never });
      const bare = await optionsFor(SPECS['apple-calendar'], 2, e());
      expect(bare).toMatchObject({ workDomains: [], selfEmail: null, ...common });
      expect(bare.native).toBe(native);
      expect(bare.signal).toBe(signal);
      expect(bare.afterAccept).toBe(afterAccept);
      const given = await optionsFor(
        { ...SPECS['apple-calendar'], workDomains: ['acme.com'], selfEmail: 'me@acme.com' } as BackfillSpec,
        2,
        e(),
      );
      expect(given).toMatchObject({ workDomains: ['acme.com'], selfEmail: 'me@acme.com', ...common });
    });

    it('imessage: the spec itself, region, files root, signal and budget', async () => {
      const opts = await optionsFor(SPECS.imessage, 2);
      expect(calls[0]!.args[1]).toBe(SPECS.imessage);
      expect(opts).toMatchObject({ region: 'GB', filesRoot: root('imessage'), ...common });
      expect(opts.signal).toBe(signal);
      expect(opts.afterAccept).toBe(afterAccept);
    });

    it('no budget and no afterAccept pass nothing, rather than undefined keys', async () => {
      for (const [kind, position] of [
        ['apple-notes', 1],
        ['apple-mail', 1],
        ['gmail', 3],
        ['google-calendar', 3],
        ['google-contacts', 3],
        ['imessage', 2],
      ] as const) {
        const opts = await optionsFor(SPECS[kind], position, env({ signal }));
        expect(opts, kind).not.toHaveProperty('maxCommittedPages');
        expect(opts, kind).not.toHaveProperty('afterAccept');
        expect(opts.signal, kind).toBe(signal);
      }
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
