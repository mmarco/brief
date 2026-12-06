/**
 * The dev fixtures (task 13.3): one module owns every BRIEF_*_FIXTURE switch
 * and fake, and production code sees none of it unless a composition root
 * installed it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { refreshIfNeeded, type GmailTokens } from '../connectors/gmail/auth';
import { FIXTURE_SELF_EMAIL, fixtureTokens, type FixtureGmailMessage } from '../connectors/gmail/test-fixtures';

const FIXTURE_CREDS = { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret' };
import { createDevFixtures, type OutlookFixtureHook } from './devFixtures';
import { devFixtures, installDevFixtures, requireDevFixtures } from './devFixturePort';

const dirs: string[] = [];
const tempDir = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'brief-devfixtures-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  installDevFixtures(null);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe('the port', () => {
  it('reports no fixture until a composition root installs one', () => {
    expect(devFixtures()).toBeNull();
    expect(() => requireDevFixtures()).toThrow('dev-fixtures-unavailable');
    const fixtures = createDevFixtures({});
    installDevFixtures(fixtures);
    expect(devFixtures()).toBe(fixtures);
  });
  it('exposes Apple compose only through an installed fixture, with exact fixture-owned bindings', async () => {
    const profile = tempDir();
    const owner = { provider: 'apple-mail' as const, accountId: 'apple-account', generation: 1 };
    const off = createDevFixtures({});
    expect(off.appleMailCompose(profile, owner)).toBeNull();
    expect(off.appleMailComposeBinding(profile, owner, '900000')).toBeNull();
    const on = createDevFixtures({ BRIEF_APPLE_MAIL_FIXTURE: '1' });
    installDevFixtures(on);
    const transport = devFixtures()!.appleMailCompose(profile, owner)!;
    const saved = await transport.saveDraft(
      {
        ...owner,
        logicalDraftId: 'logical',
        operationId: 'save',
        localRevision: 1,
        binding: null,
        expectedRevision: null,
        message: {
          from: 'me@example.test',
          to: ['ana@example.test'],
          cc: [],
          bcc: [],
          subject: 'Fixture',
          html: '<p>Fixture</p>',
          text: 'Fixture',
          semanticFingerprint: 'a'.repeat(64),
          files: [],
          thread: null,
        },
      },
      new AbortController().signal,
    );
    expect(saved.kind).toBe('saved');
    if (saved.kind !== 'saved') return;
    expect(on.appleMailComposeBinding(profile, owner, saved.snapshot.binding.messageId)).toEqual(
      saved.snapshot.binding,
    );
    expect(
      on.appleMailComposeBinding(profile, { ...owner, accountId: 'another' }, saved.snapshot.binding.messageId),
    ).toBeNull();
  });
});

describe('the switches', () => {
  it('are off with no variable set', () => {
    const f = createDevFixtures({});
    expect([f.contactsScenario(), f.gmailMode(), f.appleMailOn(), f.appleNotesOn()]).toEqual([
      null,
      undefined,
      false,
      false,
    ]);
  });
  it('read the variables they always read', () => {
    for (const [value, scenario] of [
      ['1', 'default'],
      ['slow', 'slow'],
      ['empty', 'empty'],
      ['error', 'error'],
      ['oversize', 'oversize'],
      ['groups', 'groups'],
      ['0', null],
      ['yes', null],
      ['constructor', null],
      ['toString', null],
    ] as const)
      expect(createDevFixtures({ BRIEF_CONTACTS_FIXTURE: value }).contactsScenario(), value).toBe(scenario);
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1' }).gmailMode()).toBe('1');
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE: 'oauth-pending' }).gmailMode()).toBe('oauth-pending');
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE: 'oauth-no-compose' }).gmailMode()).toBe('oauth-no-compose');
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE: '0' }).gmailMode()).toBeUndefined();
    expect(createDevFixtures({ BRIEF_APPLE_MAIL_FIXTURE: '1' }).appleMailOn()).toBe(true);
    expect(createDevFixtures({ BRIEF_APPLE_NOTES_FIXTURE: '1' }).appleNotesOn()).toBe(true);
    expect(createDevFixtures({ BRIEF_APPLE_NOTES_FIXTURE: 'true' }).appleNotesOn()).toBe(false);
  });
  it('are read when asked, not when created', () => {
    const env: NodeJS.ProcessEnv = {};
    const f = createDevFixtures(env);
    env.BRIEF_APPLE_MAIL_FIXTURE = '1';
    expect(f.appleMailOn()).toBe(true);
  });
});

describe('the Messages handoff launcher (complete-uat-ws08-compose-sending D8)', () => {
  // Value: protects=the WS-08 rule that a fixture run never opens Messages: Reply in Messages and new group handoffs are
  // recorded as {kind, at} lines in the profile instead; fails_when=the recorder exists outside BRIEF_IMESSAGE_FIXTURE=1,
  // writes anything but kind and time, or launches; why_new=complete-uat-ws08-compose-sending D8
  it('messages launcher records handoffs only in the fixture', async () => {
    const profile = tempDir();
    const log = join(profile, 'fixture-messages-handoffs.jsonl');
    for (const env of [{}, { BRIEF_IMESSAGE_FIXTURE: '0' }, { BRIEF_IMESSAGE_FIXTURE: 'yes' }])
      expect(createDevFixtures(env).messagesLauncher(profile, 'reply')).toBeUndefined();
    const env: NodeJS.ProcessEnv = {};
    const fixtures = createDevFixtures(env);
    env.BRIEF_IMESSAGE_FIXTURE = '1';
    const before = Date.now();
    await fixtures.messagesLauncher(profile, 'reply')!();
    await fixtures.messagesLauncher(profile, 'group')!();
    await fixtures.messagesLauncher(profile, 'batch')!();
    const lines = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { kind: string; at: number });
    expect(lines.map((line) => line.kind)).toEqual(['reply', 'group', 'batch']);
    for (const line of lines) {
      expect(Object.keys(line).sort()).toEqual(['at', 'kind']);
      expect(line.at).toBeGreaterThanOrEqual(before);
      expect(line.at).toBeLessThanOrEqual(Date.now());
    }
  });
});

describe('the Gmail fake sign-in', () => {
  const READ = 'https://www.googleapis.com/auth/gmail.readonly';
  const COMPOSE = 'https://www.googleapis.com/auth/gmail.compose';
  const MODIFY = 'https://www.googleapis.com/auth/gmail.modify';
  const scopes = (scope: string): string[] => scope.split(/\s+/).sort();

  it('grants read, compose and star sync on every consent', () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1' });
    expect(scopes(f.gmailTokens().scope)).toEqual([COMPOSE, MODIFY, READ]);
    expect(scopes(f.gmailTokens().scope)).toEqual([COMPOSE, MODIFY, READ]);
    expect(scopes(f.gmailTokens(FIXTURE_SELF_EMAIL).scope)).toEqual([COMPOSE, MODIFY, READ]);
  });

  it('oauth-no-star grants gmail.modify on the second consent', () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: 'oauth-no-star' });
    expect(f.gmailMode()).toBe('oauth-no-star');
    const first = f.gmailTokens();
    expect(scopes(first.scope)).toEqual([COMPOSE, READ]);
    // Allow star sync: the same account's re-consent, by its login hint.
    const second = f.gmailTokens(FIXTURE_SELF_EMAIL);
    expect(scopes(second.scope)).toEqual([COMPOSE, MODIFY, READ]);
    expect(second.accessToken).toBe(first.accessToken);
  });

  it('under oauth-no-compose grants read only first, then read and compose on the next consent', () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: 'oauth-no-compose' });
    const first = f.gmailTokens();
    expect(first.scope).toBe(READ);
    expect(first.accessToken).toBe('fixture-access-token');
    // An Enable sending re-consent for the same account, by its login hint.
    const second = f.gmailTokens(FIXTURE_SELF_EMAIL);
    expect(scopes(second.scope)).toEqual([COMPOSE, READ]);
    expect(second.accessToken).toBe('fixture-access-token');
    expect(scopes(f.gmailTokens().scope)).toEqual([COMPOSE, READ]);
  });

  it('under oauth-no-compose a second Add Google account also grants compose', () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: 'oauth-no-compose' });
    expect(f.gmailTokens().scope).toBe(READ);
    const work = f.gmailTokens();
    expect(scopes(work.scope)).toEqual([COMPOSE, READ]);
    expect(work.accessToken).not.toBe('fixture-access-token');
  });

  // A refresh keeps the credential's own grant: the fake token endpoint never
  // widens a read-only credential to compose (auth.ts keeps the previous scope
  // when a refresh reply reports none).
  const refreshed = async (f: ReturnType<typeof createDevFixtures>, tokens: GmailTokens): Promise<GmailTokens> => {
    const next = await refreshIfNeeded({ ...tokens, expiresAtMs: 0 }, FIXTURE_CREDS, f.gmail(tempDir()).fetchImpl);
    expect(next.accessToken).not.toBe(tokens.accessToken);
    return next;
  };

  it('under oauth-no-compose a refresh of the first, read-only credential stays read only', async () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: 'oauth-no-compose' });
    expect((await refreshed(f, f.gmailTokens())).scope).toBe(READ);
  });

  it('a refresh of a read, compose and star credential keeps them, for either fixture mailbox', async () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1' });
    expect(scopes((await refreshed(f, f.gmailTokens())).scope)).toEqual([COMPOSE, MODIFY, READ]);
    const work = await refreshed(f, f.gmailTokens());
    expect(work.accessToken.startsWith('fixture-access-token')).toBe(false);
    expect(scopes(work.scope)).toEqual([COMPOSE, MODIFY, READ]);
  });
});

describe('the fakes', () => {
  it('BRIEF_GMAIL_FIXTURE_STARS forces the outcome of a star write; anything else is ignored', async () => {
    const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
    const star = ['gmail', 'messages', 'modify', 'fx000001', '--add', 'STARRED', '--json', '--no-input'];
    const code = async (env: NodeJS.ProcessEnv) =>
      (await createDevFixtures(env).gmail(tempDir()).spawnFn(star, token)).code;
    expect(await code({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STARS: 'offline' })).toBe(8);
    expect(await code({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STARS: 'gone' })).toBe(5);
    expect(await code({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STARS: 'fail' })).toBe(1);
    expect(await code({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_STARS: 'bogus' })).toBe(0);
    // Read only while the Gmail fixture itself is on.
    expect(await code({ BRIEF_GMAIL_FIXTURE_STARS: 'offline' })).toBe(0);
  });
  it('__briefGmailFixture changes a star outside Brief and reports the star writes main made', async () => {
    type Hook = {
      setStarred(id: string, on: boolean): boolean;
      labelIds(id: string): string[] | null;
      starWrites(): string[];
    };
    const scope = globalThis as typeof globalThis & { __briefGmailFixture?: Hook };
    // Other tests' fixtures set it; only a Gmail fixture sets it again.
    delete scope.__briefGmailFixture;
    try {
      createDevFixtures({});
      expect(scope.__briefGmailFixture).toBeUndefined();
      const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1' });
      const hook = scope.__briefGmailFixture!;
      expect(() => hook.setStarred('fx000001', true)).toThrow('gmail-fixture-not-started');
      const gogHome = tempDir();
      const main = f.gmail(gogHome);
      const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
      await main.spawnFn(['gmail', 'messages', 'modify', 'fx000001', '--add', 'STARRED', '--json'], token);
      expect(hook.starWrites()).toEqual(['add fx000001']);
      expect(hook.labelIds('fx000001')).toEqual(['INBOX', 'STARRED']);
      expect(hook.setStarred('fx000001', false)).toBe(true);
      const walk = f.gmailWalk(gogHome);
      const raw = await walk.spawnFn(['gmail', 'raw', 'fx000001', '--format', 'full', '--json'], token);
      expect((JSON.parse(raw.stdout) as { labelIds: string[] }).labelIds).toEqual(['INBOX']);
      expect(hook.starWrites()).toEqual(['add fx000001']);
    } finally {
      delete scope.__briefGmailFixture;
    }
  });
  it('main keeps one Gmail fake and one address book; each worker walk gets a fresh Gmail fake', () => {
    const f = createDevFixtures({});
    const gogHome = tempDir();
    expect(f.gmail(gogHome)).toBe(f.gmail(gogHome));
    expect(f.gmailWalk(gogHome)).not.toBe(f.gmailWalk(gogHome));
    expect(f.contactsNative()).toBe(f.contactsNative('default'));
  });
  it("a worker walk's fresh Gmail fake sees the drafts main's fake wrote in the same gog home (R66)", async () => {
    const gogHome = tempDir();
    const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
    const flags = ['--json', '--no-input', '--enable-commands-exact=gmail.drafts.create'];
    // A walk built before the write, as a check already running while the user composes.
    const walk = createDevFixtures({}).gmailWalk(gogHome);
    const main = createDevFixtures({}).gmail(gogHome);
    const created = await main.spawnFn(
      ['gmail', 'drafts', 'create', '--subject=Hi', '--body-file', '-', ...flags],
      token,
      undefined,
      'Kept',
    );
    expect(created.code).toBe(0);
    const { message } = JSON.parse(created.stdout) as { message: { id: string } };
    const raw = await walk.spawnFn(['gmail', 'raw', message.id, '--format', 'full', '--json'], token, undefined);
    expect(raw.code).toBe(0);
    expect((JSON.parse(raw.stdout) as { labelIds: string[] }).labelIds).toEqual(['DRAFT']);
  });
  it("BRIEF_GMAIL_FIXTURE_CONTENTION: main's fake refuses a draft write within a second of a worker walk's read (D10)", async () => {
    const gogHome = tempDir();
    const env = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CONTENTION: '1' } as NodeJS.ProcessEnv;
    const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
    const create = ['gmail', 'drafts', 'create', '--subject=Hi', '--body-file', '-', '--json', '--no-input'];
    const main = createDevFixtures(env).gmail(gogHome);
    expect((await main.spawnFn(create, token, undefined, 'One')).code).toBe(0);
    const walk = createDevFixtures(env).gmailWalk(gogHome);
    const profile = ['api', 'call', 'gmail', 'v1', 'users.getProfile', '--params', '{"userId":"me"}', '--json'];
    expect((await walk.spawnFn(profile, token, undefined)).code).toBe(0);
    const refused = await main.spawnFn(create, token, undefined, 'Two');
    expect((JSON.parse(refused.stdout) as { error: { code: number } }).error.code).toBe(429);
    // Without the knob nothing contends.
    const plain = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    await plain.gmailWalk(gogHome).spawnFn(profile, token, undefined);
    expect((await plain.gmail(tempDir()).spawnFn(create, token, undefined, 'Three')).code).toBe(0);
  });
  it('BRIEF_GMAIL_FIXTURE_SLOW_WALK: the walk holds a large corpus and each read takes its time (D10)', async () => {
    const gogHome = tempDir();
    const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
    const walk = createDevFixtures({
      BRIEF_GMAIL_FIXTURE: '1',
      BRIEF_GMAIL_FIXTURE_SLOW_WALK: '1',
    } as NodeJS.ProcessEnv).gmailWalk(gogHome);
    const start = performance.now();
    const listed = await walk.spawnFn(
      ['api', 'call', 'gmail', 'v1', 'users.messages.list', '--params', '{"userId":"me","maxResults":500}', '--json'],
      token,
      undefined,
    );
    expect(performance.now() - start).toBeGreaterThanOrEqual(200);
    // The port types the fakes narrowly; the walk is a whole GmailFixture.
    const corpus = (fake: unknown): number => (fake as { messages: unknown[] }).messages.length;
    expect(corpus(walk)).toBeGreaterThanOrEqual(300);
    expect(listed.code).toBe(0);
    expect(corpus(createDevFixtures({}).gmailWalk(gogHome))).toBeLessThan(20);
  });
  it('a scenario shapes the address book snapshot', async () => {
    const f = createDevFixtures({});
    await expect(f.contactsNative('empty').fetchBoundedSnapshot(10, 10)).resolves.toMatchObject({
      cards: [],
      complete: true,
    });
    await expect(f.contactsNative('error').fetchBoundedSnapshot(10, 10)).rejects.toThrow('contacts-fixture-error');
    await expect(f.contactsNative('oversize').fetchBoundedSnapshot(10, 10)).rejects.toThrow('contacts-snapshot-limit');
  });
  it('BRIEF_CONTACTS_FIXTURE=groups selects the groups scenario', async () => {
    const f = createDevFixtures({ BRIEF_CONTACTS_FIXTURE: 'groups' });
    expect(f.contactsScenario()).toBe('groups');
    const grouped = await f.contactsNative('groups').fetchBoundedSnapshot(20_000, 10_000_000);
    expect(grouped.groupsComplete).toBe(true);
    expect(grouped.groups?.map((group) => group.name)).toEqual(['UAT Family', 'UAT Work']);
    // The same cards as the default address book, which keeps no groups.
    const plain = await f.contactsNative('default').fetchBoundedSnapshot(20_000, 10_000_000);
    expect(plain.groups).toEqual([]);
    expect(grouped.cards.map((card) => card.identifier)).toEqual(plain.cards.map((card) => card.identifier));
  });
  it('writes the Mail and Notes stores once and reuses them', async () => {
    const f = createDevFixtures({}),
      dir = tempDir();
    const index = await f.appleMailIndex(join(dir, 'mail'));
    expect(index).toBe(join(dir, 'mail', 'V10', 'MailData', 'Envelope Index'));
    const written = statSync(index).mtimeMs;
    const mail = new Database(index, { readonly: true });
    expect((mail.prepare('SELECT count(*) n FROM messages').get() as { n: number }).n).toBe(3);
    mail.close();
    expect(await f.appleMailIndex(join(dir, 'mail'))).toBe(index);
    expect(statSync(index).mtimeMs).toBe(written);
    const notes = f.appleNotesStore(join(dir, 'notes'));
    expect(notes).toBe(join(dir, 'notes', 'NoteStore.sqlite'));
    expect(existsSync(notes)).toBe(true);
    // The default store keeps its two notes; `states` (complete-uat-ws07 D4) adds the body-state notes in a store of
    // its own (source-fixtures.test.ts decodes them).
    const ids = (path: string): string[] => {
      const store = new Database(path, { readonly: true });
      try {
        return store
          .prepare('SELECT ZIDENTIFIER k FROM ZICCLOUDSYNCINGOBJECT WHERE Z_ENT=12 ORDER BY Z_PK')
          .pluck()
          .all() as string[];
      } finally {
        store.close();
      }
    };
    expect(ids(notes)).toEqual(['same-native-key', 'same-native-key']);
    const states = createDevFixtures({ BRIEF_APPLE_NOTES_FIXTURE: 'states' });
    expect(states.appleNotesOn()).toBe(true);
    const statesPath = states.appleNotesStore(join(dir, 'notes'));
    expect(statesPath).toBe(join(dir, 'notes', 'states', 'NoteStore.sqlite'));
    expect(ids(statesPath)).toEqual([
      'same-native-key',
      'uat-ok-note',
      'uat-partial-note',
      'uat-table-note',
      'uat-locked-note',
      'uat-empty-note',
      'same-native-key',
    ]);
    expect(f.appleNotesStore(join(dir, 'notes'))).toBe(notes);
  });
});

describe('the Gmail filing corpus (complete-uat-ws02-inbox-unread-attention D9)', () => {
  // The port types the fakes narrowly; each is a whole GmailFixture.
  const messagesOf = (fake: unknown): FixtureGmailMessage[] => (fake as { messages: FixtureGmailMessage[] }).messages;
  const labelled = (fake: unknown): Array<[string, string[]]> =>
    messagesOf(fake).map((m) => [m.id, m.labelIds ?? ['INBOX']]);
  const DEFAULT_IDS = ['fx000001', 'fx000002', 'fx000003', 'fx000004', 'fx000005', 'fx000006'];
  const FILING: Array<[string, string[]]> = [
    ['fxfl0001', ['UNREAD', 'INBOX']],
    ['fxfl0002', ['UNREAD', 'INBOX']],
    ['fxfl0003', ['UNREAD']],
    ['fxfl0004', ['DRAFT']],
    ['fxfl0005', ['SENT']],
    ['fxfl0006', ['STARRED', 'INBOX']],
    ...Array.from({ length: 30 }, (_, i): [string, string[]] => [
      `fxfl${String(101 + i).padStart(4, '0')}`,
      ['UNREAD', 'INBOX'],
    ]),
  ];
  const filing = { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CORPUS: 'filing' } as NodeJS.ProcessEnv;

  // Value: protects=the UAT corpus holds exactly what D9 names (two unread Inbox, one archived unread, one draft, one
  // sent, one starred from an Unknown sender, 30 more unread Inbox) in both main's fake and every worker walk;
  // fails_when=a message or label is missing, or main and the walk disagree; why_new=D9
  it('BRIEF_GMAIL_FIXTURE_CORPUS=filing adds archived, draft, sent, unread and starred messages', async () => {
    const f = createDevFixtures(filing);
    expect(f.gmailCorpus()).toBe('filing');
    const gogHome = tempDir();
    const walk = f.gmailWalk(gogHome);
    expect(labelled(walk)).toEqual([...DEFAULT_IDS.map((id): [string, string[]] => [id, ['INBOX']]), ...FILING]);
    expect(labelled(f.gmail(gogHome))).toEqual(labelled(walk));
    // The starred message's sender is in no other fixture: an Unknown Contact.
    const starred = messagesOf(walk).find((m) => m.id === 'fxfl0006')!;
    expect(messagesOf(walk).filter((m) => m.from === starred.from)).toHaveLength(1);
    // The labels reach what the walk reads.
    const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
    const raw = await walk.spawnFn(['gmail', 'raw', 'fxfl0003', '--format', 'full', '--json'], token, undefined);
    expect((JSON.parse(raw.stdout) as { labelIds: string[] }).labelIds).toEqual(['UNREAD']);
  });

  // Value: protects=existing e2e specs count the default six messages; fails_when=the filing messages leak into the
  // default corpus or an unknown corpus value adds them; why_new=D9 "the default corpora are unchanged"
  it('default corpus keeps six messages', () => {
    for (const env of [
      { BRIEF_GMAIL_FIXTURE: '1' },
      { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CORPUS: 'Filing' },
      { BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CORPUS: '1' },
    ] as NodeJS.ProcessEnv[]) {
      const f = createDevFixtures(env);
      expect(f.gmailCorpus()).toBeUndefined();
      expect(messagesOf(f.gmailWalk(tempDir())).map((m) => m.id)).toEqual(DEFAULT_IDS);
      expect(messagesOf(f.gmail(tempDir())).map((m) => m.id)).toEqual(DEFAULT_IDS);
    }
  });

  // Value: protects=the corpus knob shapes nothing unless a dev build runs the Gmail fixture; fails_when=a stray
  // variable on a packaged install (no fixtures installed) or without BRIEF_GMAIL_FIXTURE selects a corpus;
  // why_new=D9 "ignored outside dev builds"
  it('corpus knob ignored outside dev', () => {
    // A packaged main installs no fixtures (runtime.ts), so nothing reads the knob.
    installDevFixtures(null);
    expect(devFixtures()?.gmailCorpus()).toBeUndefined();
    // Without the Gmail fixture itself, the knob selects nothing.
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE_CORPUS: 'filing' }).gmailCorpus()).toBeUndefined();
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE: '0', BRIEF_GMAIL_FIXTURE_CORPUS: 'filing' }).gmailCorpus()).toBe(
      undefined,
    );
  });

  // Value: protects=UAT R02 acquires decodable corpus files through the normal walk in both mailboxes, and only while
  // the Gmail fixture is on; fails_when=main's fake and the walk disagree, the knob leaks without the fixture, or the
  // media messages reach the default corpus; why_new=complete-uat-ws07 D2
  it('BRIEF_GMAIL_FIXTURE_CORPUS=media adds the declared media messages to both mailboxes', () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CORPUS: 'media' });
    expect(f.gmailCorpus()).toBe('media');
    const ids = messagesOf(f.gmailWalk(tempDir())).map((m) => m.id);
    expect(ids).toEqual([...DEFAULT_IDS, 'fxmd0001', 'fxmd0002', 'fxmd0003', 'fxmd0004', 'fxmd0005', 'fxmd0006']);
    expect(messagesOf(f.gmail(tempDir())).map((m) => m.id)).toEqual(ids);
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE_CORPUS: 'media' }).gmailCorpus()).toBeUndefined();
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CORPUS: 'Media' }).gmailCorpus()).toBe(
      undefined,
    );
  });

  // Value: protects=the reference capture (compact-inbox-density-and-controls 8.1) reads the state its five references
  // draw, in main's fake and in the walk; fails_when=the default six leak into it, Anna's thread loses its 2 earlier
  // messages, its newest mail is not plain text at 10:22, or the attachment conversations are not exactly 2;
  // why_new=D11
  it('BRIEF_GMAIL_FIXTURE_CORPUS=references replaces the default six with the reference Inbox', () => {
    const f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_CORPUS: 'references' });
    expect(f.gmailCorpus()).toBe('references');
    const walk = messagesOf(f.gmailWalk(tempDir()));
    expect(walk.map((m) => m.id)).toEqual(messagesOf(f.gmail(tempDir())).map((m) => m.id));
    expect(walk.some((m) => DEFAULT_IDS.includes(m.id))).toBe(false);
    const anna = walk.filter((m) => (m.threadId ?? m.id) === 'fxrf0001');
    expect(anna.map((m) => m.subject)).toEqual(['Q3 pricing review', 'Q3 pricing review', 'Q3 pricing review']);
    const newest = anna.find((m) => m.id === 'fxrf0003')!;
    expect(newest.bodyHtml).toBeUndefined();
    expect(newest.bodyText).toContain('land it before the offsite');
    const at = new Date(newest.internalDate!);
    expect([at.getHours(), at.getMinutes()]).toEqual([10, 22]);
    expect(Math.max(...anna.map((m) => m.internalDate!))).toBe(newest.internalDate);
    const withFiles = new Set(walk.filter((m) => m.attachments?.length).map((m) => m.threadId ?? m.id));
    expect([...withFiles].sort()).toEqual(['fxrf0001', 'fxrf0006']);
    // Only Anna sends after the user's first mail, so no message of the thread is answered (Caught up).
    expect(anna.filter((m) => m.labelIds?.includes('SENT')).map((m) => m.id)).toEqual(['fxrf0001']);
    expect(createDevFixtures({ BRIEF_GMAIL_FIXTURE_CORPUS: 'references' }).gmailCorpus()).toBeUndefined();
  });
});

describe('Outlook fixture switch', () => {
  it('reads the mode and hands out the fake auth and the fixture fetch', async () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: 'admin-approval' } as NodeJS.ProcessEnv);
    expect(f.outlookMailMode()).toBe('admin-approval');
    const res = await f.outlookGraphFetch()('https://graph.microsoft.com/v1.0/me', {
      headers: { authorization: 'Bearer fixture-at:fixture-user@outlook.com' },
    });
    expect(res.status).toBe(200);
    await expect(
      f.microsoftAuth().interactive({
        scopes: ['https://graph.microsoft.com/Mail.Read'],
        loginHint: 'fixture-work@contoso.example',
        prompt: 'consent',
        cache: null,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'AADSTS90094' });
  });
  it('is off without the flag or with 0', () => {
    expect(createDevFixtures({} as NodeJS.ProcessEnv).outlookMailMode()).toBeUndefined();
    expect(
      createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '0' } as NodeJS.ProcessEnv).outlookMailMode(),
    ).toBeUndefined();
  });
  it('is off for any value but its three, by the reading main uses too', () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: 'foo' } as NodeJS.ProcessEnv);
    expect(f.outlookMailMode()).toBeUndefined();
    expect(() => f.microsoftAuth()).toThrow('outlook-mail-fixture-off');
  });
  it('keeps one Graph fixture per process, so a queued move is seen by the next walk', () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    expect(f.outlookGraphFetch()).toBe(f.outlookGraphFetch());
  });
  it('keeps the fake sign-in across adds: the personal mailbox first, then the work one', async () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    const add = () =>
      f.microsoftAuth().interactive({
        scopes: ['openid'],
        prompt: 'select_account',
        cache: null,
        signal: new AbortController().signal,
      });
    expect((await add()).result.username).toBe('fixture-user@outlook.com');
    expect((await add()).result.username).toBe('fixture-work@contoso.example');
  });
});

// Value: protects=the e2e hook that reads this process's Outlook fixture (its Graph call ledger, its sign-in count) and
// holds its Graph replies exists only while the Outlook fixture is on, and counts what it says it counts;
// fails_when=the hook appears without the flag, misses a Graph call or an interactive sign-in, or a hold lets a reply
// through or ignores the caller's abort; why_new=add-microsoft-outlook-mail 12.1 (e2e/outlook-mail.spec.ts); seam=none
describe('Outlook fixture e2e hook', () => {
  const hook = () =>
    (globalThis as typeof globalThis & { __briefOutlookFixture?: OutlookFixtureHook }).__briefOutlookFixture;
  beforeEach(() => {
    delete (globalThis as typeof globalThis & { __briefOutlookFixture?: OutlookFixtureHook }).__briefOutlookFixture;
  });
  const me = (f: ReturnType<typeof createDevFixtures>, signal?: AbortSignal) =>
    f.outlookGraphFetch()('https://graph.microsoft.com/v1.0/me', {
      headers: { authorization: 'Bearer fixture-at:fixture-user@outlook.com' },
      ...(signal ? { signal } : {}),
    });

  it('is absent unless the Outlook fixture is on', () => {
    createDevFixtures({});
    createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: 'foo' } as NodeJS.ProcessEnv);
    expect(hook()).toBeUndefined();
  });
  it("reads this process's Graph ledger and counts interactive sign-ins only", async () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    expect(hook()!.calls()).toEqual([]);
    expect((await me(f)).status).toBe(200);
    expect(hook()!.calls()).toEqual(['GET /v1.0/me']);
    const signal = new AbortController().signal;
    const { cache } = await f
      .microsoftAuth()
      .interactive({ scopes: ['openid'], prompt: 'select_account', cache: null, signal });
    await f.microsoftAuth().silent({ scopes: ['openid'], homeAccountId: 'x', cache });
    expect(hook()!.interactiveSignIns()).toBe(1);
  });
  it("splits the ledger by the mailbox each call's token is for, keyed by a hash, never the address", async () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    await me(f);
    await f.outlookGraphFetch()('https://graph.microsoft.com/v1.0/me/mailFolders', {
      headers: { authorization: 'Bearer fixture-at:fixture-work@contoso.example' },
    });
    expect(hook()!.callsFor('fixture-user@outlook.com')).toEqual(['GET /v1.0/me']);
    expect(hook()!.callsFor('fixture-work@contoso.example')).toEqual(['GET /v1.0/me/mailFolders']);
    expect(hook()!.callsFor('someone@example.com')).toEqual([]);
    expect(JSON.stringify(hook()!.accountCalls())).not.toMatch(/fixture-user|fixture-work|@/);
  });
  it('holds Graph replies until released, and a held request still ends on its abort', async () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    hook()!.hold();
    let settled = false;
    const held = me(f).then((r) => ((settled = true), r));
    const abort = new AbortController();
    const aborted = me(f, abort.signal);
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    abort.abort();
    await expect(aborted).rejects.toMatchObject({ name: 'AbortError' });
    hook()!.release();
    expect((await held).status).toBe(200);
    expect(hook()!.calls()).toEqual(['GET /v1.0/me']);
  });

  const graph = (f: ReturnType<typeof createDevFixtures>, path: string, init: RequestInit = {}) =>
    f.outlookGraphFetch()(`https://graph.microsoft.com/v1.0${path}`, {
      ...init,
      headers: { authorization: 'Bearer fixture-at:fixture-user@outlook.com', 'content-type': 'application/json' },
    });
  const flagWrite = (f: ReturnType<typeof createDevFixtures>, id: string, flagStatus: string, signal?: AbortSignal) =>
    graph(f, `/me/messages/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ flag: { flagStatus } }),
      ...(signal ? { signal } : {}),
    });
  const flagOf = async (f: ReturnType<typeof createDevFixtures>, id: string) =>
    ((await (await graph(f, `/me/messages/${id}`)).json()) as { flag: { flagStatus: string } }).flag.flagStatus;
  const inboxDelta = async (f: ReturnType<typeof createDevFixtures>, token?: number) => {
    const path = `/me/mailFolders/fx-p-inbox/messages/delta${token === undefined ? '' : `?$deltatoken=${token}`}`;
    let res = await graph(f, path);
    // The personal Inbox's first delta read answers 429 once (the fixture's throttle).
    if (res.status === 429) res = await graph(f, path);
    return (await res.json()) as { value: Array<{ id: string }> };
  };

  // Value: protects=the Outlook fixture answers the star writer's flag PATCH like Graph, records it for e2e, and the
  // next check's delta and message read see the new flag, while an external `setFlag` changes it without a write;
  // fails_when=a flag write is refused, not recorded, not queued for the next delta, or a broader PATCH is accepted on a
  // received message; why_new=complete-uat-ws03-chat-threads-stars 5.2 (D11); seam=none
  it("outlook fixture star write updates the next check's flag", async () => {
    const f = createDevFixtures({ BRIEF_OUTLOOK_MAIL_FIXTURE: '1' } as NodeJS.ProcessEnv);
    await inboxDelta(f);
    expect(await flagOf(f, 'fx-p-in-2')).toBe('notFlagged');
    const res = await flagWrite(f, 'fx-p-in-2', 'flagged');
    expect(res.status).toBe(200);
    expect(((await res.json()) as { flag: { flagStatus: string } }).flag.flagStatus).toBe('flagged');
    expect(hook()!.starWrites()).toEqual(['flagged fx-p-in-2']);
    expect(hook()!.flagOf('fx-p-in-2')).toBe('flagged');
    expect((await inboxDelta(f, 0)).value.map((c) => c.id)).toEqual(['fx-p-in-2']);
    expect(await flagOf(f, 'fx-p-in-2')).toBe('flagged');
    // An external change: the next check reads it, and it is no star write.
    expect(hook()!.setFlag('fx-p-in-2', 'notFlagged')).toBe(true);
    expect(hook()!.setFlag('fx-unknown', 'flagged')).toBe(false);
    expect((await inboxDelta(f, 1)).value.map((c) => c.id)).toEqual(['fx-p-in-2']);
    expect(await flagOf(f, 'fx-p-in-2')).toBe('notFlagged');
    expect(hook()!.starWrites()).toEqual(['flagged fx-p-in-2']);
    // Anything beyond the flag on a received message stays refused, and no star write is recorded for it.
    const broader = await graph(f, '/me/messages/fx-p-in-2', {
      method: 'PATCH',
      body: JSON.stringify({ flag: { flagStatus: 'flagged' }, subject: 'x' }),
    });
    expect(broader.status).toBe(400);
    expect((await flagWrite(f, 'fx-p-in-2', 'complete')).status).toBe(400);
    expect(hook()!.starWrites()).toEqual(['flagged fx-p-in-2']);
  });

  // Value: protects=BRIEF_OUTLOOK_MAIL_FIXTURE_STARS fails every star write the named way while recording the attempt,
  // and leaves the flag as it was; fails_when=an outcome is ignored, changes the flag, or `hang` ignores the abort;
  // why_new=complete-uat-ws03-chat-threads-stars 5.2 (D11); seam=none
  it('BRIEF_OUTLOOK_MAIL_FIXTURE_STARS fails star writes as fail, offline, gone or hang', async () => {
    const fixtures = (stars: string) =>
      createDevFixtures({
        BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
        BRIEF_OUTLOOK_MAIL_FIXTURE_STARS: stars,
      } as NodeJS.ProcessEnv);
    let f = fixtures('fail');
    expect((await flagWrite(f, 'fx-p-in-2', 'flagged')).status).toBe(400);
    expect(hook()!.starWrites()).toEqual(['flagged fx-p-in-2']);
    expect(hook()!.flagOf('fx-p-in-2')).toBe('notFlagged');
    f = fixtures('offline');
    await expect(flagWrite(f, 'fx-p-in-2', 'flagged')).rejects.toThrow(TypeError);
    f = fixtures('gone');
    expect((await flagWrite(f, 'fx-p-in-2', 'flagged')).status).toBe(404);
    f = fixtures('hang');
    const abort = new AbortController();
    const hanging = flagWrite(f, 'fx-p-in-2', 'flagged', abort.signal);
    await new Promise((r) => setTimeout(r, 20));
    expect(hook()!.starWrites()).toEqual(['flagged fx-p-in-2']);
    abort.abort();
    await expect(hanging).rejects.toMatchObject({ name: 'AbortError' });
    expect(hook()!.flagOf('fx-p-in-2')).toBe('notFlagged');
    // Reads are unaffected, and an unknown value is no outcome.
    expect(await flagOf(f, 'fx-p-in-2')).toBe('notFlagged');
    f = fixtures('sometimes');
    expect((await flagWrite(f, 'fx-p-in-2', 'flagged')).status).toBe(200);
  });
});

describe('compose knobs (complete-uat-ws08-compose-sending D8)', () => {
  const ALL_GMAIL =
    'save-fail,send-lost,send-lost-unsent,send-lost-gone,check-fail,send-hang,lossy-draft,lossy-changed';
  const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
  const gog = (f: ReturnType<typeof createDevFixtures>, gogHome: string, args: string[], stdin?: string) =>
    f.gmail(gogHome).spawnFn([...args, '--json', '--no-input'], token, undefined, stdin);
  const createDraft = (f: ReturnType<typeof createDevFixtures>, gogHome: string) =>
    gog(f, gogHome, ['gmail', 'drafts', 'create', '--to=anna@example.com', '--subject=Hi', '--body-file', '-'], 'Body');
  const graph = (f: ReturnType<typeof createDevFixtures>, path: string, init: RequestInit = {}) =>
    f.outlookGraphFetch()(`https://graph.microsoft.com/v1.0${path}`, {
      ...init,
      headers: { authorization: 'Bearer fixture-at:fixture-user@outlook.com', 'content-type': 'application/json' },
    });
  const outlookDraft = async (f: ReturnType<typeof createDevFixtures>) => {
    const res = await graph(f, '/me/messages', { method: 'POST', body: JSON.stringify({ subject: 'Hi' }) });
    return { status: res.status, id: res.status === 201 ? ((await res.json()) as { id: string }).id : '' };
  };
  const outlookMessage = async (f: ReturnType<typeof createDevFixtures>, id: string) => {
    const res = await graph(f, `/me/messages/${id}`);
    return res.status === 200 ? ((await res.json()) as { isDraft: boolean }) : res.status;
  };

  // Value: protects=each BRIEF_GMAIL_FIXTURE_COMPOSE / BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE value reaches main's fakes,
  // which answer the provider's own calls that way; fails_when=a value is dropped, an unknown one is accepted, or a fake
  // writes before a save-fail or sends on send-lost-unsent; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('BRIEF_GMAIL_FIXTURE_COMPOSE forces compose outcomes; anything else is ignored', async () => {
    const gmail = (value: string) =>
      [
        ...createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_COMPOSE: value }).gmailComposeOutcomes(),
      ].sort();
    expect(gmail(ALL_GMAIL)).toEqual([...ALL_GMAIL.split(',')].sort());
    expect(gmail(' send-lost , bogus,lossy-draft')).toEqual(['lossy-draft', 'send-lost']);
    expect(gmail('sometimes')).toEqual([]);
    const outlook = (value: string) =>
      [
        ...createDevFixtures({
          BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
          BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE: value,
        } as NodeJS.ProcessEnv).outlookComposeOutcomes(),
      ].sort();
    // Outlook takes the send values and check-fail.
    expect(outlook(ALL_GMAIL)).toEqual([
      'check-fail',
      'save-fail',
      'send-hang',
      'send-lost',
      'send-lost-gone',
      'send-lost-unsent',
    ]);
    expect(outlook('bogus')).toEqual([]);

    // Gmail: save-fail refuses a create before anything is written.
    let gogHome = tempDir();
    let f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_COMPOSE: 'save-fail' });
    expect((await createDraft(f, gogHome)).code).not.toBe(0);
    expect(JSON.parse((await gog(f, gogHome, ['gmail', 'drafts', 'list', '--all'])).stdout)).toEqual({ drafts: [] });
    // send-lost-unsent: the send fails, and the draft is still there, unsent.
    gogHome = tempDir();
    f = createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_COMPOSE: 'send-lost-unsent' });
    const draftId = (JSON.parse((await createDraft(f, gogHome)).stdout) as { draftId: string }).draftId;
    expect((await gog(f, gogHome, ['gmail', 'drafts', 'send', draftId])).code).not.toBe(0);
    expect((await gog(f, gogHome, ['gmail', 'drafts', 'get', draftId])).code).toBe(0);

    // Outlook: save-fail refuses the create; send-lost sends, then the response is lost.
    const outlookWith = (value: string) =>
      createDevFixtures({
        BRIEF_OUTLOOK_MAIL_FIXTURE: '1',
        BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE: value,
      } as NodeJS.ProcessEnv);
    expect((await outlookDraft(outlookWith('save-fail'))).status).toBe(500);
    let o = outlookWith('send-lost');
    let draft = await outlookDraft(o);
    await expect(graph(o, `/me/messages/${draft.id}/send`, { method: 'POST' })).rejects.toThrow(TypeError);
    expect(await outlookMessage(o, draft.id)).toMatchObject({ isDraft: false });
    o = outlookWith('send-lost-unsent');
    draft = await outlookDraft(o);
    await expect(graph(o, `/me/messages/${draft.id}/send`, { method: 'POST' })).rejects.toThrow(TypeError);
    expect(await outlookMessage(o, draft.id)).toMatchObject({ isDraft: true });
    o = outlookWith('send-lost-gone');
    draft = await outlookDraft(o);
    await expect(graph(o, `/me/messages/${draft.id}/send`, { method: 'POST' })).rejects.toThrow(TypeError);
    expect(await outlookMessage(o, draft.id)).toBe(404);
    o = outlookWith('send-hang');
    draft = await outlookDraft(o);
    const abort = new AbortController();
    const hanging = graph(o, `/me/messages/${draft.id}/send`, { method: 'POST', signal: abort.signal });
    await new Promise((r) => setTimeout(r, 20));
    abort.abort();
    await expect(hanging).rejects.toMatchObject({ name: 'AbortError' });
    expect(await outlookMessage(o, draft.id)).toMatchObject({ isDraft: true });
  });

  // Value: protects=a stray compose knob on a run without the source fixture changes nothing; fails_when=either knob is
  // read while its fixture is off; why_new=complete-uat-ws08-compose-sending 1.1 (D8); seam=none
  it('compose knobs do nothing without the fixture', async () => {
    const env = {
      BRIEF_GMAIL_FIXTURE_COMPOSE: ALL_GMAIL,
      BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE: ALL_GMAIL,
    } as NodeJS.ProcessEnv;
    const off = createDevFixtures(env);
    expect(off.gmailComposeOutcomes().size).toBe(0);
    expect(off.outlookComposeOutcomes().size).toBe(0);
    expect(createDevFixtures({ ...env, BRIEF_GMAIL_FIXTURE: '0' }).gmailComposeOutcomes().size).toBe(0);
    // Main's Gmail fake, built while the switch is off, saves and sends as it always did.
    const gogHome = tempDir();
    const created = await createDraft(off, gogHome);
    expect(created.code).toBe(0);
    const draftId = (JSON.parse(created.stdout) as { draftId: string }).draftId;
    expect((await gog(off, gogHome, ['gmail', 'drafts', 'send', draftId])).code).toBe(0);
    expect(JSON.parse((await gog(off, gogHome, ['gmail', 'drafts', 'list', '--all'])).stdout)).toEqual({ drafts: [] });
  });
});
