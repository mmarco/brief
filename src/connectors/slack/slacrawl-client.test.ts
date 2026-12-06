import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SlackSendExecution } from '../../shared/web/slackSend';
import { afterEach, describe, expect, it } from 'vitest';
import { createSlacrawlDb } from './testing/slacrawlDb';
import {
  SLACRAWL_COMMANDS,
  SlacrawlClient,
  SlacrawlError,
  SlackSessionLostError,
  assertAllowed,
  classifyHelperCode,
  type SlacrawlSpawnFn,
} from './slacrawl-client';

interface Script {
  stdout?: string[];
  code?: number;
  hang?: boolean;
}
interface Call {
  file: string;
  args: readonly string[];
  options: SpawnOptions;
  killed: string[];
  stdin: string;
}

function fakeSpawn(script: Script): { spawnFn: SlacrawlSpawnFn; calls: Call[] } {
  const calls: Call[] = [];
  const spawnFn: SlacrawlSpawnFn = (file, args, options) => {
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough();
    const call: Call = { file, args, options, killed: [], stdin: '' };
    stdin.on('data', (chunk: Buffer) => {
      call.stdin += chunk.toString('utf8');
    });
    calls.push(call);
    Object.assign(child, {
      stdout,
      stderr,
      stdin,
      kill: (sig: string) => {
        call.killed.push(sig);
        stdout.end();
        stderr.end();
        setImmediate(() => child.emit('close', null));
        return true;
      },
    });
    setImmediate(() => {
      for (const line of script.stdout ?? []) if (!stdout.writableEnded) stdout.write(line);
      if (script.hang || stdout.writableEnded) return;
      stdout.end();
      stderr.end();
      setImmediate(() => child.emit('close', script.code ?? 0));
    });
    return child;
  };
  return { spawnFn, calls };
}

const STORE = '/profile/slack/stores/abc';
const STORE_DB =
  process.platform === 'win32' ? '\\profile\\slack\\stores\\abc\\slacrawl.db' : '/profile/slack/stores/abc/slacrawl.db';
const STORE_HOME =
  process.platform === 'win32' ? '\\profile\\slack\\stores\\abc\\.home' : '/profile/slack/stores/abc/.home';
const SESSION = { token: 'xoxc-secret-token', cookie: 'xoxd-secret-cookie' };
const ev = (event: string, fields: Record<string, unknown> = {}): string => `${JSON.stringify({ event, ...fields })}\n`;
const PACE = { history: 40, files: 20, search: 10, meta: 30 };

function client(script: Script, extra: Partial<ConstructorParameters<typeof SlacrawlClient>[0]> = {}) {
  const { spawnFn, calls } = fakeSpawn(script);
  return {
    calls,
    c: new SlacrawlClient({
      binaryPath: '/bin/slacrawl',
      storeDir: STORE,
      session: SESSION,
      spawnFn,
      baseEnv: {
        PATH: '/usr/bin:/bin',
        HOME: '/Users/me',
        ANTHROPIC_API_KEY: 'sk-secret',
        LLMAPI_API_KEY: 'k',
        BRIEF_GMAIL_OAUTH_CLIENT_SECRET: 's',
      },
      ...extra,
    }),
  };
}

describe('the command boundary', () => {
  it('pins exactly these operations and their flags', () => {
    expect(SLACRAWL_COMMANDS).toEqual({
      authTest: ['brief', 'auth-test'],
      authSignout: ['brief', 'auth-signout'],
      eraseMessage: [
        'brief',
        'erase-message',
        '--db',
        '{db}',
        '--team',
        '{team}',
        '--conversation',
        '{conversation}',
        '--ts',
        '{ts}',
      ],
      boot: ['brief', 'boot', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
      counts: ['brief', 'counts', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
      suggest: [
        'brief',
        'suggest',
        '--db',
        '{db}',
        '--since-days',
        '365',
        '--rpm-search',
        '{rpmSearch}',
        '--rpm-meta',
        '{rpmMeta}',
      ],
      sync: [
        'brief',
        'sync',
        '--db',
        '{db}',
        '--conversations-file',
        '{file}',
        '--rpm-history',
        '{rpmHistory}',
        '--rpm-meta',
        '{rpmMeta}',
      ],
      filesFetch: [
        'brief',
        'files-fetch',
        '--db',
        '{db}',
        '--file',
        '{fileId}',
        '--output',
        '{out}',
        '--rpm-files',
        '{rpmFiles}',
      ],
      threads: ['brief', 'threads', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
      threadsUntil: ['brief', 'threads', '--db', '{db}', '--until-ts', '{ts}', '--rpm-meta', '{rpmMeta}'],
      replies: [
        'brief',
        'replies',
        '--db',
        '{db}',
        '--threads-file',
        '{file}',
        '--rpm-history',
        '{rpmHistory}',
        '--rpm-meta',
        '{rpmMeta}',
      ],
      sweep: ['brief', 'sweep', '--db', '{db}', '--conversations-file', '{file}', '--rpm-search', '{rpmSearch}'],
      send: ['brief', 'send', '--db', '{db}', '--request-stdin'],
      sendStatus: ['brief', 'send-status', '--db', '{db}', '--request-stdin'],
      react: ['brief', 'react', '--db', '{db}', '--request-stdin'],
      reactionStatus: ['brief', 'reaction-status', '--db', '{db}', '--request-stdin'],
      bootYield: ['brief', 'boot', '--db', '{db}', '--rpm-meta', '{rpmMeta}', '--yield-file', '{yieldFile}'],
      emoji: ['brief', 'emoji', '--db', '{db}', '--rpm-meta', '{rpmMeta}'],
      emojiFetch: [
        'brief',
        'emoji-fetch',
        '--db',
        '{db}',
        '--out',
        '{out}',
        '--names-file',
        '{file}',
        '--yield-file',
        '{yieldFile}',
      ],
      countsYield: ['brief', 'counts', '--db', '{db}', '--rpm-meta', '{rpmMeta}', '--yield-file', '{yieldFile}'],
      suggestYield: [
        'brief',
        'suggest',
        '--db',
        '{db}',
        '--since-days',
        '365',
        '--rpm-search',
        '{rpmSearch}',
        '--rpm-meta',
        '{rpmMeta}',
        '--yield-file',
        '{yieldFile}',
      ],
      syncYield: [
        'brief',
        'sync',
        '--db',
        '{db}',
        '--conversations-file',
        '{file}',
        '--rpm-history',
        '{rpmHistory}',
        '--rpm-meta',
        '{rpmMeta}',
        '--yield-file',
        '{yieldFile}',
      ],
      repliesYield: [
        'brief',
        'replies',
        '--db',
        '{db}',
        '--threads-file',
        '{file}',
        '--rpm-history',
        '{rpmHistory}',
        '--rpm-meta',
        '{rpmMeta}',
        '--yield-file',
        '{yieldFile}',
      ],
      threadsYield: ['brief', 'threads', '--db', '{db}', '--rpm-meta', '{rpmMeta}', '--yield-file', '{yieldFile}'],
      threadsUntilYield: [
        'brief',
        'threads',
        '--db',
        '{db}',
        '--until-ts',
        '{ts}',
        '--rpm-meta',
        '{rpmMeta}',
        '--yield-file',
        '{yieldFile}',
      ],
      sweepYield: [
        'brief',
        'sweep',
        '--db',
        '{db}',
        '--conversations-file',
        '{file}',
        '--rpm-search',
        '{rpmSearch}',
        '--yield-file',
        '{yieldFile}',
      ],
    });
  });

  it.each([
    [['brief', 'threads', '--db', '/x/slacrawl.db', '--rpm-meta', '30'], 'threads'],
    [
      ['brief', 'threads', '--db', '/x/slacrawl.db', '--until-ts', '1758300000.000100', '--rpm-meta', '30'],
      'threadsUntil',
    ],
    [
      [
        'brief',
        'replies',
        '--db',
        '/x/slacrawl.db',
        '--threads-file',
        '/x/replies.json',
        '--rpm-history',
        '20',
        '--rpm-meta',
        '30',
      ],
      'replies',
    ],
    [
      ['brief', 'sweep', '--db', '/x/slacrawl.db', '--conversations-file', '/x/sweep.json', '--rpm-search', '10'],
      'sweep',
    ],
  ])('allows %j as %s', (argv, name) => {
    expect(assertAllowed(argv)).toBe(name);
  });

  it.each([
    [['sync']],
    [['brief', 'send-message', '--channel', 'C1']],
    [['brief', 'auth-test', '--token', 'xoxc-x']],
    [['brief', 'boot', '--db', 'relative.db', '--rpm-meta', '30']],
    [['brief', 'boot', '--db', '/x/slacrawl.db', '--rpm-meta', '0']],
    [['brief', 'files-fetch', '--db', '/x/slacrawl.db', '--file', '--output', '--output', '/o', '--rpm-files', '10']],
    [['brief', 'files-fetch', '--db', '/x/slacrawl.db', '--file', 'F1; rm', '--output', '/o', '--rpm-files', '10']],
    [
      [
        'brief',
        'sync',
        '--db',
        '/x/slacrawl.db',
        '--conversations-file',
        '/x/c.txt',
        '--rpm-history',
        '40',
        '--rpm-meta',
        '30',
      ],
    ],
    [['brief', 'threads', '--db', '/x/slacrawl.db', '--until-ts', 'yesterday', '--rpm-meta', '30']],
    [['brief', 'threads', '--db', '/x/slacrawl.db', '--max-pages', '99', '--rpm-meta', '30']],
    [
      [
        'brief',
        'replies',
        '--db',
        '/x/slacrawl.db',
        '--threads-file',
        '/x/replies.txt',
        '--rpm-history',
        '20',
        '--rpm-meta',
        '30',
      ],
    ],
    [
      [
        'brief',
        'sweep',
        '--db',
        '/x/slacrawl.db',
        '--conversations-file',
        '/x/sweep.json',
        '--rpm-search',
        '10',
        '--rpm-meta',
        '30',
      ],
    ],
    [['brief', 'sweep', '--db', '/x/slacrawl.db', '--query', 'in:#general', '--rpm-search', '10']],
  ])('refuses %j before spawning', (argv) => {
    expect(() => assertAllowed(argv)).toThrow(SlacrawlError);
  });

  it('never puts the session in argv', async () => {
    const { c, calls } = client({
      stdout: [
        ev('start'),
        ev('done', { team_id: 'T1', team: 'Acme', user_id: 'U1', user: 'me', url: 'https://acme.slack.com/' }),
      ],
    });
    await c.authTest();
    const call = calls[0]!;
    expect(call.args.join(' ')).not.toMatch(/xox[cd]-/);
    expect(call.options.env?.SLACK_TOKEN).toBe(SESSION.token);
    expect(call.options.env?.SLACK_COOKIE).toBe(SESSION.cookie);
  });

  it('gives the child a minimal environment', async () => {
    const { c, calls } = client(
      { stdout: [ev('done', { team_id: 'T1', team: 'Acme', user_id: 'U1', user: 'me', url: '' })] },
      { proxy: 'http://proxy.corp:8080', fixtureEnv: { SLACRAWL_STUB_SCENARIO: 'default', OTHER: 'x' } },
    );
    await c.authTest();
    const env = calls[0]!.options.env!;
    expect(Object.keys(env).sort()).toEqual([
      'HOME',
      'HTTPS_PROXY',
      'LANG',
      'NO_COLOR',
      'PATH',
      'SLACK_COOKIE',
      'SLACK_TOKEN',
      'SLACRAWL_STUB_SCENARIO',
    ]);
    expect(env.HOME).toBe(STORE_HOME);
    expect(env.HTTPS_PROXY).toBe('http://proxy.corp:8080');
  });

  it('drops a malformed proxy', () => {
    expect(client({}, { proxy: 'PROXY host:1; rm' }).c.childEnv().HTTPS_PROXY).toBeUndefined();
  });
});

describe('results and errors', () => {
  it('reads the auth result', async () => {
    const { c } = client({
      stdout: [
        ev('start'),
        ev('done', {
          team_id: 'T1',
          team: 'Acme',
          user_id: 'U1',
          user: 'me',
          url: 'https://acme.slack.com/',
          enterprise_id: 'E1',
        }),
      ],
    });
    await expect(c.authTest()).resolves.toEqual({
      teamId: 'T1',
      team: 'Acme',
      userId: 'U1',
      user: 'me',
      url: 'https://acme.slack.com/',
      enterpriseId: 'E1',
    });
  });

  it('maps an invalid-auth event to a lost session', async () => {
    const { c } = client({ stdout: [ev('start'), ev('error', { code: 'invalid-auth' })], code: 3 });
    await expect(c.counts(PACE)).rejects.toBeInstanceOf(SlackSessionLostError);
  });

  it.each([
    ['rate-paused', 'slack-rate-paused'],
    ['offline', 'slack-offline'],
    ['file-gone', 'slack-file-gone'],
    ['ext-too-new', 'slack-schema-drift'],
    ['weird', 'slack-helper-failed'],
  ] as const)('maps helper code %s to %s', (helper, brief) => {
    expect(classifyHelperCode(helper)).toBe(brief);
  });

  // Value: protects=the Slack sign-in dialog's counts come from the helper's catalog progress, and an older helper or a bad line never fails the read (show-import-progress D7); fails_when=a phase is misread, a malformed line fails the command, or an unknown phase is reported; why_new=brief-v0.2.7 adds the events; seam=none (fake helper output)
  const BOOT_DONE = ev('done', {
    boot: {
      team_id: 'T1',
      user_id: 'U1',
      conversations: 4,
      starred: 1,
      muted: 0,
      sections: 1,
      vips: 0,
      mpdms_complete: true,
    },
  });
  it('parses catalog, counts and suggest progress lines', async () => {
    const seen: unknown[] = [];
    const boot = client({
      stdout: [ev('start'), ev('progress', { phase: 'catalog', channels: 412, direct_messages: 61 }), BOOT_DONE],
    });
    await boot.c.boot(PACE, { onCatalogProgress: (p) => seen.push(p) });
    const counts = client({
      stdout: [
        ev('start'),
        ev('progress', { phase: 'counts', conversations: 473, unread: 37 }),
        ev('done', { counts: { conversations: 473, unread: 37 } }),
      ],
    });
    await counts.c.counts(PACE, { onCatalogProgress: (p) => seen.push(p) });
    const suggest = client({
      stdout: [
        ev('start'),
        ev('progress', { phase: 'suggest', reached_ts: '1717200000' }),
        ev('progress', { phase: 'suggest', suggested: 18 }),
        ev('done', { suggest: { from_me_total: 3, mentions_total: 2, conversations: 18 } }),
      ],
    });
    await suggest.c.suggest(PACE, { onCatalogProgress: (p) => seen.push(p) });
    expect(seen).toEqual([
      { phase: 'catalog', channels: 412, directMessages: 61 },
      { phase: 'counts', unread: 37 },
      { phase: 'suggest', suggestReachedAt: 1_717_200_000_000 },
      { phase: 'suggest', suggested: 18 },
    ]);
  });

  it('ignores a malformed progress line without failing the command', async () => {
    const seen: unknown[] = [];
    const { c } = client({
      stdout: [ev('start'), ev('progress', { phase: 'catalog', channels: 'many', direct_messages: -1 }), BOOT_DONE],
    });
    await expect(c.boot(PACE, { onCatalogProgress: (p) => seen.push(p) })).resolves.toMatchObject({ conversations: 4 });
    expect(seen).toEqual([]);
  });

  it('ignores an unknown phase', async () => {
    const seen: unknown[] = [];
    const { c } = client({ stdout: [ev('start'), ev('progress', { phase: 'people', people: 9 }), BOOT_DONE] });
    await c.boot(PACE, { onCatalogProgress: (p) => seen.push(p) });
    expect(seen).toEqual([]);
  });

  it('an old helper that sends no progress completes with no callback', async () => {
    const seen: unknown[] = [];
    const { c } = client({ stdout: [ev('start'), BOOT_DONE] });
    await expect(c.boot(PACE, { onCatalogProgress: (p) => seen.push(p) })).resolves.toMatchObject({ team_id: 'T1' });
    expect(seen).toEqual([]);
  });

  it('reports sync progress and the result', async () => {
    const seen: unknown[] = [];
    const { c, calls } = client({
      stdout: [
        ev('start'),
        ev('progress', { phase: 'conversation', conversation_id: 'C1', done: 1, total: 2 }),
        ev('progress', { phase: 'conversation', conversation_id: 'C9', done: 2, total: 2, unavailable: true }),
        ev('done', { workspace_id: 'T1', conversations: 2 }),
      ],
    });
    await expect(c.sync(`${STORE}/walk.json`, PACE, { onProgress: (p) => seen.push(p) })).resolves.toEqual({
      workspaceId: 'T1',
      conversations: 2,
    });
    expect(seen).toEqual([
      { phase: 'conversation', done: 1, total: 2, conversationId: 'C1' },
      { phase: 'conversation', done: 2, total: 2, conversationId: 'C9', unavailable: true },
    ]);
    expect(calls[0]!.args).toEqual([
      'brief',
      'sync',
      '--db',
      STORE_DB,
      '--conversations-file',
      `${STORE}/walk.json`,
      '--rpm-history',
      '40',
      '--rpm-meta',
      '30',
    ]);
  });

  it('reads the followed-threads view down to a mark, thread replies and a sweep', async () => {
    const threads = client({
      stdout: [
        ev('start'),
        ev('done', { threads: { pages: 1, threads: 3, newest_latest_reply: '1758300000.000100', reached: true } }),
      ],
    });
    await expect(threads.c.threads('1758200000.000100', PACE)).resolves.toEqual({
      pages: 1,
      threads: 3,
      newestLatestReply: '1758300000.000100',
      reached: true,
    });
    expect(threads.calls[0]!.args).toEqual([
      'brief',
      'threads',
      '--db',
      STORE_DB,
      '--until-ts',
      '1758200000.000100',
      '--rpm-meta',
      '30',
    ]);
    const first = client({
      stdout: [ev('done', { threads: { pages: 2, threads: 12, newest_latest_reply: '', reached: false } })],
    });
    await expect(first.c.threads(null, PACE)).resolves.toMatchObject({ reached: false });
    expect(first.calls[0]!.args).toEqual(['brief', 'threads', '--db', STORE_DB, '--rpm-meta', '30']);
    const replies = client({
      stdout: [ev('done', { workspace_id: 'T1', replies: { threads: 2, unavailable: 0, messages: 5 } })],
    });
    // A helper before brief-v0.2.3 sends no `failed`: none were refused.
    await expect(replies.c.replies(`${STORE}/replies.json`, PACE)).resolves.toEqual({
      threads: 2,
      unavailable: 0,
      failed: 0,
      messages: 5,
    });
    expect(replies.calls[0]!.args).toEqual([
      'brief',
      'replies',
      '--db',
      STORE_DB,
      '--threads-file',
      `${STORE}/replies.json`,
      '--rpm-history',
      '40',
      '--rpm-meta',
      '30',
    ]);
    const sweep = client({
      stdout: [ev('done', { sweep: { conversations: 2, ok: 1, unsupported: 1, errors: 0, hits: 4, pages: 1 } })],
    });
    await expect(sweep.c.sweep(`${STORE}/sweep.json`, PACE)).resolves.toEqual({
      conversations: 2,
      ok: 1,
      unsupported: 1,
      errors: 0,
      hits: 4,
    });
    expect(sweep.calls[0]!.args).toEqual([
      'brief',
      'sweep',
      '--db',
      STORE_DB,
      '--conversations-file',
      `${STORE}/sweep.json`,
      '--rpm-search',
      '10',
    ]);
    const malformed = client({ stdout: [ev('done', { threads: { pages: 1 } })] });
    await expect(malformed.c.threads(null, PACE)).rejects.toMatchObject({ code: 'slack-helper-malformed' });
  });

  it('reads page heartbeats as progress of the conversation being walked, and ignores phases it does not know', async () => {
    const seen: unknown[] = [];
    const { c } = client({
      stdout: [
        ev('start'),
        ev('progress', { phase: 'page', conversation_id: 'C1', messages: 200 }),
        ev('progress', { phase: 'thread', conversation_id: 'C1', done: 1, total: 1 }),
        ev('progress', { phase: 'conversation', conversation_id: 'C1', done: 1, total: 1 }),
        ev('progress', { phase: 'users', done: 1, total: 1 }),
        ev('done', { workspace_id: 'T1', conversations: 1 }),
      ],
    });
    await c.sync(`${STORE}/walk.json`, PACE, { onProgress: (p) => seen.push(p) });
    expect(seen).toEqual([
      { phase: 'page', done: 0, total: 0, conversationId: 'C1', messages: 200 },
      { phase: 'conversation', done: 1, total: 1, conversationId: 'C1' },
      { phase: 'users', done: 1, total: 1 },
    ]);
  });

  // Value: protects=page heartbeats keep a long walk alive past the silence limit, and silence still kills it; fails_when=heartbeats stop resetting the stall timer; why_new=the margin was 10 ms beats against a 40 ms limit on real timers, flaky on a loaded machine; seam=spawnFn
  it('keeps a walk alive while page heartbeats arrive, and kills it when they stop', async () => {
    const beat = (n: number) => ev('progress', { phase: 'page', conversation_id: 'C1', messages: n });
    // Heartbeats come every 10 ms for about 400 ms, against a 150 ms stall limit: the walk outlasts the limit
    // nearly three times (so only the heartbeats keep it alive), while a gap between two beats would have to
    // grow fifteenfold on a loaded machine to trip it.
    const spawnFn: SlacrawlSpawnFn = (_file, _args, _options) => {
      const child = new EventEmitter() as ChildProcess & EventEmitter;
      const stdout = new PassThrough(),
        stderr = new PassThrough();
      let n = 0;
      const timer = setInterval(() => {
        n++;
        if (n < 40) {
          stdout.write(beat(n));
          return;
        }
        clearInterval(timer);
        stdout.end(ev('done', { workspace_id: 'T1', conversations: 1 }));
        stderr.end();
        setImmediate(() => child.emit('close', 0));
      }, 10);
      Object.assign(child, {
        stdout,
        stderr,
        kill: () => {
          clearInterval(timer);
          stdout.end();
          stderr.end();
          setImmediate(() => child.emit('close', null));
          return true;
        },
      });
      return child;
    };
    const alive = new SlacrawlClient({
      binaryPath: '/bin/slacrawl',
      storeDir: STORE,
      session: SESSION,
      spawnFn,
      stallMs: 150,
    });
    await expect(alive.sync(`${STORE}/walk.json`, PACE)).resolves.toEqual({ workspaceId: 'T1', conversations: 1 });
    const { c } = client({ stdout: [ev('start'), beat(1)], hang: true }, { stallMs: 40 });
    await expect(c.sync(`${STORE}/walk.json`, PACE)).rejects.toMatchObject({ code: 'slack-helper-stalled' });
  });

  // Value: protects=a conversation or thread Slack refused reaches the driver as a typed refusal (ids and Slack's code only) while the walk goes on, and a refusal event that is not well-formed fails the run as malformed output instead of being read as a finished conversation; fails_when=the client drops conversation_error/thread_error, reports them as progress, accepts a code or id outside their shapes, or loses the done result; why_new=the fork's brief-v0.2.3 events are new (P1 "one refused conversation blocks every later check"); seam=none
  it('reports refused conversations and threads, ignores fields it does not know, and keeps the result', async () => {
    const refused: unknown[] = [],
      progress: unknown[] = [];
    const sync = client({
      stdout: [
        ev('conversation_error', {
          conversation_id: 'C0BAD',
          code: 'restricted_action',
          done: 1,
          total: 2,
          extra: { nested: true },
        }),
        ev('progress', { phase: 'conversation', conversation_id: 'D1', done: 2, total: 2 }),
        ev('done', { workspace_id: 'T1', conversations: 2 }),
      ],
    });
    await expect(
      sync.c.sync(`${STORE}/walk.json`, PACE, {
        onProgress: (p) => progress.push(p),
        onConversationError: (e) => refused.push(e),
      }),
    ).resolves.toEqual({ workspaceId: 'T1', conversations: 2 });
    expect(refused).toEqual([{ conversationId: 'C0BAD', code: 'restricted_action' }]);
    expect(progress).toEqual([{ phase: 'conversation', done: 2, total: 2, conversationId: 'D1' }]);

    const threads: unknown[] = [];
    const replies = client({
      stdout: [
        ev('thread_error', {
          conversation_id: 'C1',
          thread_ts: '1758300000.000100',
          code: 'ekm_access_denied',
          done: 1,
          total: 2,
        }),
        ev('done', { workspace_id: 'T1', replies: { threads: 1, unavailable: 0, failed: 1, messages: 3 } }),
      ],
    });
    await expect(
      replies.c.replies(`${STORE}/replies.json`, PACE, { onThreadError: (e) => threads.push(e) }),
    ).resolves.toEqual({ threads: 1, unavailable: 0, failed: 1, messages: 3 });
    expect(threads).toEqual([{ conversationId: 'C1', threadTs: '1758300000.000100', code: 'ekm_access_denied' }]);
  });

  // Value: protects=a thread Slack refused inside sync's walk (fork brief-v0.2.4) reaches the driver as a typed thread refusal, never as a finished or refused conversation, and a malformed one fails the run; fails_when=sync drops thread_error, reads it as conversation progress or a conversation refusal, or accepts one outside its shape; why_new=2026-10-05 review finding (CRITICAL): a refused thread ended its conversation's walk, and 0.2.4 reports it from sync; seam=none
  it('reports a thread refused inside a walk, and fails on a malformed one', async () => {
    const threads: unknown[] = [],
      refused: unknown[] = [],
      progress: unknown[] = [];
    const sync = client({
      stdout: [
        ev('thread_error', {
          conversation_id: 'C1',
          thread_ts: '1758300000.000100',
          code: 'ekm_access_denied',
          done: 0,
          total: 1,
        }),
        ev('progress', { phase: 'conversation', conversation_id: 'C1', done: 1, total: 1 }),
        ev('done', { workspace_id: 'T1', conversations: 1 }),
      ],
    });
    await expect(
      sync.c.sync(`${STORE}/walk.json`, PACE, {
        onProgress: (p) => progress.push(p),
        onConversationError: (e) => refused.push(e),
        onThreadError: (e) => threads.push(e),
      }),
    ).resolves.toEqual({ workspaceId: 'T1', conversations: 1 });
    expect(threads).toEqual([{ conversationId: 'C1', threadTs: '1758300000.000100', code: 'ekm_access_denied' }]);
    expect(refused).toEqual([]);
    expect(progress).toEqual([{ phase: 'conversation', done: 1, total: 1, conversationId: 'C1' }]);
    const bad = client({
      stdout: [
        ev('thread_error', { conversation_id: 'C1', thread_ts: 'yesterday', code: 'restricted_action' }),
        ev('done', { workspace_id: 'T1', conversations: 1 }),
      ],
    });
    await expect(bad.c.sync(`${STORE}/walk.json`, PACE, { onThreadError: () => {} })).rejects.toMatchObject({
      code: 'slack-helper-malformed',
    });
  });

  // Value: protects=see above (a refusal that is not ids and a Slack code never reaches the database); fails_when=the client accepts a malformed conversation_error or thread_error; why_new=the events are new; seam=none
  it.each([
    ['sync', ev('conversation_error', { conversation_id: 'C1', code: 'Restricted: see the message text' })],
    ['sync', ev('conversation_error', { code: 'restricted_action' })],
    ['sync', ev('conversation_error', { conversation_id: '../x', code: 'restricted_action' })],
    ['replies', ev('thread_error', { conversation_id: 'C1', thread_ts: 'yesterday', code: 'restricted_action' })],
    ['replies', ev('thread_error', { conversation_id: 'C1', thread_ts: '1758300000.000100', code: 'x'.repeat(65) })],
  ])('fails %s on a malformed refusal: %s', async (command, line) => {
    const done =
      command === 'sync'
        ? ev('done', { workspace_id: 'T1', conversations: 1 })
        : ev('done', { workspace_id: 'T1', replies: { threads: 0, unavailable: 0, failed: 1, messages: 0 } });
    const { c } = client({ stdout: [line, done] });
    const run =
      command === 'sync'
        ? c.sync(`${STORE}/walk.json`, PACE, { onConversationError: () => {} })
        : c.replies(`${STORE}/replies.json`, PACE, { onThreadError: () => {} });
    await expect(run).rejects.toMatchObject({ code: 'slack-helper-malformed' });
  });

  // Value: protects=a refusal event whose unknown field holds U+2028 is still one event (the helper's framing splits on '\n' only); fails_when=the client frames with node:readline or splits on U+2028/U+2029; why_new=the refusal events are new; seam=none
  it('keeps a U+2028 inside a refusal event', async () => {
    const line = `${JSON.stringify({ event: 'conversation_error', conversation_id: 'C1', code: 'team_access_not_granted', note: 'a\u2028b\u2029c' })}\n`;
    const { c } = client({ stdout: [line, ev('done', { workspace_id: 'T1', conversations: 1 })] });
    const refused: string[] = [];
    await expect(
      c.sync(`${STORE}/walk.json`, PACE, { onConversationError: (e) => refused.push(`${e.conversationId}:${e.code}`) }),
    ).resolves.toMatchObject({ conversations: 1 });
    expect(refused).toEqual(['C1:team_access_not_granted']);
  });

  it('treats a line that is not JSON as malformed', async () => {
    const { c } = client({ stdout: ['panic: oops\n'] });
    await expect(c.counts(PACE)).rejects.toMatchObject({ code: 'slack-helper-malformed' });
  });

  it('keeps a U+2028 inside one event', async () => {
    const { c } = client({
      stdout: [
        `${JSON.stringify({ event: 'progress', phase: 'conversation', conversation_id: 'C X', done: 1, total: 1 })}\n`,
        ev('done', { workspace_id: 'T1', conversations: 1 }),
      ],
    });
    const seen: string[] = [];
    await c.sync(`${STORE}/walk.json`, PACE, { onProgress: (p) => seen.push(p.conversationId ?? '') });
    expect(seen).toEqual(['C X']);
  });

  it('kills and reaps a stalled child', async () => {
    const { c, calls } = client({ stdout: [ev('start')], hang: true }, { stallMs: 20 });
    await expect(c.counts(PACE)).rejects.toMatchObject({ code: 'slack-helper-stalled' });
    expect(calls[0]!.killed).toContain('SIGTERM');
  });

  it('cancels on abort', async () => {
    const ac = new AbortController();
    const { c } = client({ stdout: [ev('start')], hang: true }, { stallMs: 0 });
    const p = c.boot(PACE, { signal: ac.signal });
    setTimeout(() => ac.abort(), 5);
    await expect(p).rejects.toMatchObject({ code: 'slack-cancelled' });
  });

  it('reports a missing binary', async () => {
    const c = new SlacrawlClient({ binaryPath: '/no/such/slacrawl', storeDir: STORE, session: SESSION });
    await expect(c.authTest()).rejects.toMatchObject({ code: 'slack-helper-missing' });
  });

  it('never carries the session in an error', async () => {
    const { c } = client({ stdout: [ev('error', { code: 'invalid-auth' })], code: 3 });
    const err = await c.authTest().catch((e: unknown) => e);
    expect(String(err)).not.toMatch(/xox/);
    expect(JSON.stringify(err)).not.toMatch(/xox/);
  });

  it('sends only the fixed command, with text on bounded stdin and a verified receipt', async () => {
    const receipt = {
      team_id: 'T1',
      self_id: 'U1',
      conversation_id: 'C1',
      thread_ts: null,
      ts: '1700000001.000001',
      client_message_id: '11111111-1111-4111-8111-111111111111',
    };
    const { c, calls } = client({ stdout: [ev('done', { send: { state: 'acknowledged', receipt } })] });
    const input = {
      id: '22222222-2222-4222-8222-222222222222',
      teamId: 'T1',
      selfId: 'U1',
      nativeConversationId: 'C1',
      parentId: null,
      clientMessageId: receipt.client_message_id,
      authorizationId: '33333333-3333-4333-8333-333333333333',
      dispatchedAt: 1700000000000,
      payloadDigest: 'a'.repeat(64),
      payload: 'private send body',
    } as SlackSendExecution;
    await expect(c.sendText(input)).resolves.toEqual({
      state: 'acknowledged',
      receipt: {
        teamId: 'T1',
        selfId: 'U1',
        conversationId: 'C1',
        threadTs: null,
        ts: '1700000001.000001',
        clientMessageId: receipt.client_message_id,
      },
    });
    expect(calls[0]!.args).toEqual(['brief', 'send', '--db', STORE_DB, '--request-stdin']);
    expect(calls[0]!.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    expect(calls[0]!.stdin).toContain('private send body');
    expect(JSON.stringify(calls[0]!.args)).not.toContain('private send body');
  });

  it('returns an inconclusive status miss and surfaces a read yield', async () => {
    const status = client({ stdout: [ev('done', { send_status: { state: 'not-found' } })] });
    await expect(
      status.c.sendStatus({
        teamId: 'T1',
        selfId: 'U1',
        conversationId: 'C1',
        threadTs: null,
        clientMessageId: '11111111-1111-4111-8111-111111111111',
        ts: null,
        dispatchedAt: 1700000000000,
      }),
    ).resolves.toEqual({ state: 'not-found' });
    const yielded = client({ stdout: [ev('yielded', { workspace_id: 'T1' })] });
    await expect(yielded.c.sync(`${STORE}/walk.json`, PACE, { yieldFile: `${STORE}/work.signal` })).resolves.toEqual({
      workspaceId: 'T1',
      conversations: 0,
      yielded: true,
    });
    expect(yielded.calls[0]!.args).toContain('--yield-file');
  });
});

// erase-helper-cached-records: Delete from Brief's local erase of one message from the workspace's own store.
describe('eraseMessage', () => {
  const target = { teamId: 'T0TEAM', conversationId: 'C0CHAN', ts: '1700000000.000100' };
  it('runs the one pinned offline shape without the session and returns the confirmed erase', async () => {
    const { c, calls } = client({
      stdout: [ev('start'), ev('done', { erase: { erased: true, remaining: 0, checkpoint: 'truncated' } })],
    });
    expect(await c.eraseMessage(target)).toEqual({ erased: true, checkpoint: 'truncated' });
    expect(calls[0]!.args).toEqual([
      'brief',
      'erase-message',
      '--db',
      STORE_DB,
      '--team',
      'T0TEAM',
      '--conversation',
      'C0CHAN',
      '--ts',
      '1700000000.000100',
    ]);
    const env = calls[0]!.options.env!;
    expect(env.SLACK_TOKEN).toBeUndefined();
    expect(env.SLACK_COOKIE).toBeUndefined();
    expect(env.HTTPS_PROXY).toBeUndefined();
  });

  it('accepts an already absent message and refuses anything that is not a confirmed empty store', async () => {
    expect(
      await client({
        stdout: [ev('done', { erase: { erased: false, remaining: 0, checkpoint: 'busy' } })],
      }).c.eraseMessage(target),
    ).toEqual({ erased: false, checkpoint: 'busy' });
    await expect(
      client({ stdout: [ev('done', { erase: { erased: true, remaining: 1, checkpoint: 'busy' } })] }).c.eraseMessage(
        target,
      ),
    ).rejects.toMatchObject({ code: 'slack-helper-malformed' });
    await expect(client({ stdout: [ev('done', {})] }).c.eraseMessage(target)).rejects.toMatchObject({
      code: 'slack-helper-malformed',
    });
    await expect(
      client({ stdout: [ev('error', { code: 'usage' })], code: 2 }).c.eraseMessage(target),
    ).rejects.toBeInstanceOf(SlacrawlError);
  });

  it('refuses malformed identities before a process starts', async () => {
    const { c, calls } = client({ stdout: [] });
    await expect(c.eraseMessage({ ...target, conversationId: '--db' })).rejects.toMatchObject({
      code: 'slack-command-refused',
    });
    await expect(c.eraseMessage({ ...target, ts: '17000' })).rejects.toMatchObject({ code: 'slack-command-refused' });
    await expect(c.eraseMessage({ ...target, teamId: 't lower' })).rejects.toMatchObject({
      code: 'slack-command-refused',
    });
    expect(calls).toHaveLength(0);
  });
});

describe('custom emoji commands (brief-v0.2.8)', () => {
  const OUT = '/profile/slack/stores/abc/emoji-staging';
  const NAMES = '/profile/slack/stores/abc/emoji-names.json';
  const YIELD = '/profile/slack/stores/abc/read-yield';

  it('emojiList runs the one pinned shape, without a yield file, and returns the count', async () => {
    const { c, calls } = client(
      { stdout: [ev('progress', { phase: 'emoji', listed: 3 }), ev('done', { emoji: { listed: 3 } })] },
      { readYieldFile: YIELD },
    );
    await expect(c.emojiList(PACE)).resolves.toEqual({ listed: 3 });
    expect(calls[0]?.args).toEqual(['brief', 'emoji', '--db', STORE_DB, '--rpm-meta', '30']);
  });

  it('emojiFetch runs the one pinned shape with no session in the environment', async () => {
    const { c, calls } = client({ stdout: [ev('done', { emoji_fetch: { yielded: false } })] }, { proxy: 'http://p:1' });
    await expect(c.emojiFetch(NAMES, OUT, YIELD)).resolves.toEqual({ yielded: false });
    expect(calls[0]?.args).toEqual([
      'brief',
      'emoji-fetch',
      '--db',
      STORE_DB,
      '--out',
      OUT,
      '--names-file',
      NAMES,
      '--yield-file',
      YIELD,
    ]);
    const env = calls[0]?.options.env ?? {};
    expect(env.SLACK_TOKEN).toBeUndefined();
    expect(env.SLACK_COOKIE).toBeUndefined();
    expect(env.HTTPS_PROXY).toBe('http://p:1');
  });

  it('refuses emoji-fetch without a yield file and with an added address', () => {
    const ok = ['brief', 'emoji-fetch', '--db', STORE_DB, '--out', OUT, '--names-file', NAMES, '--yield-file', YIELD];
    expect(assertAllowed(ok)).toBe('emojiFetch');
    expect(() => assertAllowed(ok.slice(0, 8))).toThrow(SlacrawlError);
    expect(() => assertAllowed([...ok, '--url', 'https://emoji.slack-edge.com/x.png'])).toThrow(SlacrawlError);
  });

  it('tells onImage each line one time and reports a yield', async () => {
    const file = 'a'.repeat(64);
    const { c } = client({
      stdout: [
        ev('emoji_image', { emoji_image: { name: 'chef-kiss', outcome: 'ok', file } }),
        ev('emoji_image', { emoji_image: { name: 'gone', outcome: 'http-error' } }),
        ev('done', { emoji_fetch: { yielded: true } }),
      ],
    });
    const lines: unknown[] = [];
    await expect(c.emojiFetch(NAMES, OUT, YIELD, { onImage: (l) => lines.push(l) })).resolves.toEqual({
      yielded: true,
    });
    expect(lines).toEqual([
      { name: 'chef-kiss', outcome: 'ok', file },
      { name: 'gone', outcome: 'http-error' },
    ]);
  });

  it.each([
    ['an unknown outcome', { name: 'x', outcome: 'surprise' }],
    ['a file name that is not a sha256', { name: 'x', outcome: 'ok', file: '../../etc/passwd' }],
    ['an ok line with no file', { name: 'x', outcome: 'ok' }],
  ])('rejects %s as malformed output', async (_label, line) => {
    const { c } = client({
      stdout: [ev('emoji_image', { emoji_image: line }), ev('done', { emoji_fetch: { yielded: false } })],
    });
    await expect(c.emojiFetch(NAMES, OUT, YIELD)).rejects.toMatchObject({ code: 'slack-helper-malformed' });
  });
});

// add-emoji-reactions-and-picker D3: the user's own reaction on one named message (brief-v0.2.9, extension 7).
describe('reaction commands (brief-v0.2.9)', () => {
  const stores: string[] = [];
  afterEach(() => {
    for (const dir of stores.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  /** A real store directory whose `brief_ext` is `ext`: `react` reads it before a process starts. */
  function storeAt(ext: number): string {
    const root = mkdtempSync(join(tmpdir(), 'brief-react-client-'));
    stores.push(root);
    const dir = join(root, 'store');
    const db = createSlacrawlDb(dir);
    db.prepare('UPDATE brief_ext SET version=? WHERE id=1').run(ext);
    db.close();
    return dir;
  }
  const request = {
    teamId: 'T0TEAM',
    selfId: 'U0ME',
    conversationId: 'C0CHAN',
    messageTs: '1700000100.000100',
    name: '+1::skin-tone-3',
    action: 'add' as const,
    requestId: '44444444-4444-4444-8444-444444444444',
    authorizationId: '55555555-5555-4555-8555-555555555555',
  };
  const done = (react: unknown): string => ev('done', { react });

  it('sends the request as JSON on stdin and no value in its arguments', async () => {
    const storeDir = storeAt(7);
    const { c, calls } = client({ stdout: [ev('start'), done({ state: 'confirmed', mirror: 'fresh' })] }, { storeDir });
    await expect(c.react(request)).resolves.toEqual({ state: 'confirmed', mirror: 'fresh' });
    expect(calls[0]!.args).toEqual(['brief', 'react', '--db', join(storeDir, 'slacrawl.db'), '--request-stdin']);
    expect(calls[0]!.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    expect(JSON.parse(calls[0]!.stdin)).toEqual({
      team_id: 'T0TEAM',
      self_id: 'U0ME',
      conversation_id: 'C0CHAN',
      message_ts: '1700000100.000100',
      name: '+1::skin-tone-3',
      action: 'add',
      request_id: request.requestId,
      authorization_id: request.authorizationId,
    });
    const argv = JSON.stringify(calls[0]!.args);
    for (const value of ['+1', 'C0CHAN', '1700000100', 'T0TEAM', 'U0ME', request.requestId, request.authorizationId])
      expect(argv).not.toContain(value);
    expect(calls[0]!.options.env).toMatchObject({ SLACK_TOKEN: SESSION.token, SLACK_COOKIE: SESSION.cookie });
  });

  it.each([
    ['confirmed, absent', { state: 'confirmed', mirror: 'absent' }, { state: 'confirmed', mirror: 'absent' }],
    ['confirmed, stale', { state: 'confirmed', mirror: 'stale' }, { state: 'confirmed', mirror: 'stale' }],
    ['a refusal', { state: 'rejected', code: 'is_archived' }, { state: 'rejected', code: 'is_archived' }],
    [
      'a rate limit in seconds',
      { state: 'rejected', code: 'ratelimited', retry_after: 7 },
      { state: 'rejected', code: 'ratelimited', retryAfter: 7 },
    ],
    ['uncertainty', { state: 'uncertain' }, { state: 'uncertain' }],
  ])('reads %s', async (_label, line, outcome) => {
    const { c } = client({ stdout: [ev('start'), done(line)] }, { storeDir: storeAt(7) });
    await expect(c.react(request)).resolves.toEqual(outcome);
  });

  it.each([
    ['an unknown state', [done({ state: 'maybe' })]],
    ['a confirmed result with no mirror', [done({ state: 'confirmed' })]],
    ['a refusal code outside the pattern', [done({ state: 'rejected', code: 'Not Allowed' })]],
    ['a line that is not JSON', ['{"event":"done","react":\n']],
    ['no done event', [ev('start')]],
  ])('reads %s as uncertain', async (_label, stdout) => {
    const { c } = client({ stdout }, { storeDir: storeAt(7) });
    await expect(c.react(request)).resolves.toEqual({ state: 'uncertain' });
  });

  it('reads an error event before dispatch as a refusal with its code', async () => {
    const lost = client(
      { stdout: [ev('start'), ev('error', { code: 'invalid-auth' })], code: 3 },
      { storeDir: storeAt(7) },
    );
    await expect(lost.c.react(request)).resolves.toEqual({ state: 'rejected', code: 'invalid-auth' });
    const usage = client({ stdout: [ev('error', { code: 'usage' })], code: 2 }, { storeDir: storeAt(7) });
    await expect(usage.c.react(request)).resolves.toEqual({ state: 'rejected', code: 'usage' });
  });

  it('refuses before a process starts when the store is below extension 7 or missing', async () => {
    for (const storeDir of [storeAt(6), storeAt(5), join(tmpdir(), 'brief-no-store-here')]) {
      const { c, calls } = client({ stdout: [done({ state: 'confirmed', mirror: 'fresh' })] }, { storeDir });
      await expect(c.react(request)).resolves.toEqual({ state: 'rejected', code: 'reactions-unsupported' });
      await expect(c.reactionStatus(request)).resolves.toEqual({ state: 'unavailable' });
      expect(calls).toHaveLength(0);
    }
  });

  it('refuses a malformed request before a process starts', async () => {
    const storeDir = storeAt(7);
    for (const bad of [
      { messageTs: 'yesterday' },
      { name: '' },
      { conversationId: 'c0chan' },
      { requestId: 'not-a-uuid' },
      { action: 'toggle' as 'add' },
    ]) {
      const { c, calls } = client({ stdout: [done({ state: 'confirmed', mirror: 'fresh' })] }, { storeDir });
      await expect(c.react({ ...request, ...bad })).resolves.toEqual({ state: 'rejected', code: 'usage' });
      expect(calls).toHaveLength(0);
    }
  });

  it('reads reaction-status as read with the mirror, or unavailable', async () => {
    const storeDir = storeAt(7);
    const status = (line: unknown, code = 0) =>
      client({ stdout: [ev('start'), ev('done', { reaction_status: line })], code }, { storeDir });
    const fresh = status({ state: 'read', mirror: 'fresh' });
    await expect(fresh.c.reactionStatus(request)).resolves.toEqual({ state: 'read', mirror: 'fresh' });
    expect(fresh.calls[0]!.args).toEqual([
      'brief',
      'reaction-status',
      '--db',
      join(storeDir, 'slacrawl.db'),
      '--request-stdin',
    ]);
    expect(JSON.parse(fresh.calls[0]!.stdin)).toMatchObject({ message_ts: request.messageTs, name: request.name });
    await expect(status({ state: 'read', mirror: 'absent' }).c.reactionStatus(request)).resolves.toEqual({
      state: 'read',
      mirror: 'absent',
    });
    await expect(status({ state: 'unavailable' }).c.reactionStatus(request)).resolves.toEqual({
      state: 'unavailable',
    });
    await expect(status({ state: 'read' }).c.reactionStatus(request)).resolves.toEqual({ state: 'unavailable' });
    await expect(status({ state: 'read', mirror: 'fresh' }, 4).c.reactionStatus(request)).resolves.toEqual({
      state: 'unavailable',
    });
  });
});
