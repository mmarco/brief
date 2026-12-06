import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import {
  buildBriefReactionRequest,
  digestBriefRequest,
  type BriefSendRequest,
  type LegacyBriefFileRequest,
} from './send-protocol.js';
import {
  WACLI_COMMANDS,
  WacliClient,
  WacliError,
  WhatsappLinkLostError,
  assertAllowed,
  classifyHelperError,
  wacliSupportsReactions,
  type WacliSpawnFn,
} from './wacli-client';

interface Script {
  stderr?: string[];
  stdout?: string;
  code?: number;
  /** Never exit on its own (stall/cancel tests). */
  hang?: boolean;
}

interface Call {
  file: string;
  args: readonly string[];
  options: SpawnOptions;
  killed: string[];
  stdin: string;
}

function fakeSpawn(scripts: Script | Script[]): { spawnFn: WacliSpawnFn; calls: Call[] } {
  const calls: Call[] = [];
  const spawnFn: WacliSpawnFn = (file, args, options) => {
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const stdin = new PassThrough();
    const call: Call = { file, args, options, killed: [], stdin: '' };
    stdin.on('data', (chunk: Buffer) => {
      call.stdin += chunk.toString('utf8');
    });
    calls.push(call);
    const script = Array.isArray(scripts) ? scripts[calls.length - 1] : scripts;
    if (!script) throw new Error('Missing fake helper response');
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
      for (const line of script.stderr ?? []) if (!stderr.writableEnded) stderr.write(line);
      if (script.hang || stdout.writableEnded) return;
      if (script.stdout) stdout.write(script.stdout);
      stdout.end();
      stderr.end();
      setImmediate(() => child.emit('close', script.code ?? 0));
    });
    return child;
  };
  return { spawnFn, calls };
}

const briefRequest: BriefSendRequest = {
  protocolVersion: 1,
  operationId: 'op-1',
  authorizationId: 'auth-1',
  accountJid: '14155550001@s.whatsapp.net',
  storeBinding: 'store-epoch-1',
  kind: 'text',
  targetJid: '14155550002@s.whatsapp.net',
  text: 'Hello',
};

const oldFileRequest: LegacyBriefFileRequest = {
  protocolVersion: 1,
  operationId: 'old-file-op',
  authorizationId: 'old-auth',
  accountJid: '14155552699@s.whatsapp.net',
  storeBinding: 'store-epoch-1',
  kind: 'file',
  targetJid: '14155550002@s.whatsapp.net',
  file: {
    path: '/brief-fixture-absent/old.txt',
    sha256: 'a'.repeat(64),
    size: 4,
    name: 'old.txt',
    mime: 'text/plain',
    presentation: 'document',
  },
};

const oldFileDigest = 'dd83c974369f51fe4ee28811d988884eb488dcda1246f21be5df630eb075a4cc';

describe('Brief helper command boundary', () => {
  it('checks the offline old-file receipt before exact authorization-bound execute replay', async () => {
    const receipt = {
      operationId: oldFileRequest.operationId,
      state: 'acknowledged',
      requestDigest: oldFileDigest,
      nativeId: 'old-native',
      envelope: { receipt: 'held' },
    };
    const { c, calls } = client([
      { stdout: `${JSON.stringify(receipt)}\n` },
      { stdout: `${JSON.stringify(receipt)}\n` },
    ]);
    expect(await c.executeOperation(oldFileRequest)).toMatchObject(receipt);
    expect(calls.map((call) => call.args)).toEqual([
      ['--store', STORE, '--read-only', 'brief', 'operation-status'],
      ['--store', STORE, 'brief', 'execute'],
    ]);
    expect(JSON.parse(calls[1]?.stdin ?? '')).toMatchObject({ ...oldFileRequest, requestDigest: oldFileDigest });
  });

  it('stops an old-file request after a missing or mismatched offline receipt', async () => {
    const absent = client([{ code: 1, stderr: ['brief-operation-failed\n'] }]);
    await expect(absent.c.executeOperation(oldFileRequest)).rejects.toBeDefined();
    expect(absent.calls.map((call) => call.args)).toEqual([
      ['--store', STORE, '--read-only', 'brief', 'operation-status'],
    ]);
    const changed = client([
      {
        stdout: `${JSON.stringify({ operationId: oldFileRequest.operationId, state: 'acknowledged', requestDigest: '0'.repeat(64), nativeId: 'old-native', envelope: {} })}\n`,
      },
    ]);
    await expect(changed.c.executeOperation(oldFileRequest)).rejects.toBeDefined();
    expect(changed.calls).toHaveLength(1);
    const wrongOperation = client([
      {
        stdout: `${JSON.stringify({ operationId: 'different-op', state: 'acknowledged', requestDigest: oldFileDigest, nativeId: 'old-native', envelope: {} })}\n`,
      },
    ]);
    await expect(wrongOperation.c.executeOperation(oldFileRequest)).rejects.toBeDefined();
    expect(wrongOperation.calls).toHaveLength(1);
  });

  it('rejects a partial old-file identity before any helper command', async () => {
    const partial = {
      ...oldFileRequest,
      file: { ...oldFileRequest.file, expectedDevice: 42 },
    } as unknown as LegacyBriefFileRequest;
    const { c, calls } = client({});
    await expect(c.executeOperation(partial)).rejects.toBeDefined();
    expect(calls).toHaveLength(0);
  });

  it('writes one bounded JSON request on stdin and verifies the immutable result', async () => {
    const raw = {
      operationId: 'op-1',
      state: 'acknowledged',
      requestDigest: digestBriefRequest(briefRequest),
      nativeId: 'native-1',
      envelope: { ID: 'native-1' },
    };
    const { c, calls } = client({ stdout: `${JSON.stringify(raw)}\n` });
    expect(await c.executeOperation(briefRequest)).toMatchObject(raw);
    expect(calls[0]?.args).toEqual(['--store', STORE, 'brief', 'execute']);
    expect(calls[0]?.options.stdio).toEqual(['pipe', 'pipe', 'pipe']);
    expect(JSON.parse(calls[0]?.stdin ?? '')).toMatchObject({ ...briefRequest, requestDigest: raw.requestDigest });
  });

  // add-emoji-reactions-and-picker D4: the same pinned `brief execute` shape, the reaction only on stdin.
  it('sends a reaction through the pinned execute shape with the emoji only on stdin', async () => {
    const request = buildBriefReactionRequest({
      protocolVersion: 1,
      operationId: 'op-react',
      authorizationId: 'auth-react',
      accountJid: briefRequest.accountJid,
      storeBinding: briefRequest.storeBinding,
      targetJid: '14155550002@s.whatsapp.net',
      reaction: { messageId: 'msg-1', senderJid: null, emoji: '😂' },
    });
    const raw = { operationId: 'op-react', state: 'uncertain', requestDigest: request.requestDigest };
    const { c, calls } = client({ stdout: `${JSON.stringify(raw)}\n` }, { platform: 'darwin' });
    expect(await c.executeOperation(request)).toMatchObject(raw);
    expect(calls[0]?.args).toEqual(['--store', STORE, 'brief', 'execute']);
    expect(calls[0]?.args.join(' ')).not.toContain('😂');
    expect(JSON.parse(calls[0]?.stdin ?? '')).toEqual(request);
  });

  it('refuses a reaction before any process where the pinned helper has no reaction kind (Windows)', async () => {
    expect(wacliSupportsReactions('darwin')).toBe(true);
    expect(wacliSupportsReactions('win32')).toBe(false);
    const request = buildBriefReactionRequest({
      protocolVersion: 1,
      operationId: 'op-react',
      authorizationId: 'auth-react',
      accountJid: briefRequest.accountJid,
      storeBinding: briefRequest.storeBinding,
      targetJid: '14155550002@s.whatsapp.net',
      reaction: { messageId: 'msg-1', senderJid: null, emoji: '😂' },
    });
    const { c, calls } = client({}, { platform: 'win32' });
    await expect(c.executeOperation(request)).rejects.toMatchObject({ code: 'whatsapp-command-refused' });
    expect(calls).toHaveLength(0);
  });

  it('uses offline read-only status and refuses a changed result identity', async () => {
    const lookup = {
      protocolVersion: 1 as const,
      operationId: 'op-1',
      accountJid: briefRequest.accountJid,
      storeBinding: briefRequest.storeBinding,
    };
    const { c, calls } = client({
      stdout: `${JSON.stringify({ operationId: 'op-1', state: 'uncertain', requestDigest: digestBriefRequest(briefRequest) })}\n`,
    });
    expect(await c.operationStatus(lookup)).toMatchObject({ state: 'uncertain' });
    expect(calls[0]?.args).toEqual(['--store', STORE, '--read-only', 'brief', 'operation-status']);
    expect(JSON.parse(calls[0]?.stdin ?? '')).toEqual(lookup);
    const wrong = client({
      stdout: `${JSON.stringify({ operationId: 'other', state: 'uncertain', requestDigest: digestBriefRequest(briefRequest) })}\n`,
    });
    await expect(wrong.c.operationStatus(lookup)).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
  });
});

const STORE = '/profile/whatsapp/stores/abc';
const STORE_HOME =
  process.platform === 'win32' ? '\\profile\\whatsapp\\stores\\abc\\.home' : '/profile/whatsapp/stores/abc/.home';
const ev = (event: string, data?: Record<string, unknown>): string =>
  `${JSON.stringify({ event, ...(data ? { data } : {}), ts: 1 })}\n`;
const ok = (data: unknown): string => `${JSON.stringify({ success: true, data, error: null })}\n`;
const fail = (error: string): string => `${JSON.stringify({ success: false, data: null, error })}\n`;

function client(script: Script | Script[], extra: Partial<ConstructorParameters<typeof WacliClient>[0]> = {}) {
  const { spawnFn, calls } = fakeSpawn(script);
  return {
    calls,
    c: new WacliClient({
      binaryPath: '/bin/wacli',
      storeDir: STORE,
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
  it('pins exactly seven operations and their flags', () => {
    expect(WACLI_COMMANDS).toEqual({
      pair: ['--events', 'auth', '--qr-format', 'text', '--idle-exit', '30s'],
      status: ['--read-only', '--json', 'auth', 'status'],
      logout: ['--json', '--timeout', '20s', 'auth', 'logout'],
      syncOnce: [
        '--events',
        '--json',
        'sync',
        '--once',
        '--presence-mode',
        'quiet',
        '--idle-exit',
        '30s',
        '--max-reconnect',
        '30s',
      ],
      historyBackfill: [
        '--events',
        '--json',
        'history',
        'backfill',
        '--chat',
        '{chat}',
        '--count',
        '500',
        '--requests',
        '{requests}',
        '--wait',
        '60s',
        '--idle-exit',
        '5s',
      ],
      mediaDownload: [
        '--read-only',
        '--json',
        '--timeout',
        '30m',
        'media',
        'download',
        '--chat',
        '{chat}',
        '--id',
        '{id}',
        '--output',
        '{out}',
      ],
      mediaRetry: [
        '--events',
        '--json',
        '--timeout',
        '3m',
        '--lock-wait',
        '2m',
        'media',
        'retry',
        '--chat',
        '{chat}',
        '--before',
        '{before}',
        '--limit',
        '{limit}',
        '--wait',
        '30s',
      ],
    });
  });

  it.each([
    [['--store', STORE, 'send', 'text', '--to', '+1', '--message', 'hi']],
    [['--store', STORE, 'chats', 'mark-read', '--jid', 'x']],
    [['--store', STORE, 'presence', 'typing']],
    [['--store', STORE, 'messages', 'delete', '--chat', 'x', '--id', 'y']],
    [['--store', STORE, 'contacts', 'import-system']],
    [['--store', STORE, '--events', 'sync', '--follow']],
    [
      [
        '--store',
        STORE,
        '--events',
        'sync',
        '--once',
        '--presence-mode',
        'normal',
        '--idle-exit',
        '30s',
        '--max-reconnect',
        '30s',
      ],
    ],
    [['--account', 'x', 'auth', 'status']],
    [
      [
        '--store',
        STORE,
        '--read-only',
        '--json',
        'media',
        'download',
        '--chat',
        '--output',
        '--id',
        'y',
        '--output',
        '/x',
      ],
    ],
    // A re-upload request only ever names a date and a bounded count, never "all pending".
    [
      [
        '--store',
        STORE,
        '--events',
        '--json',
        '--timeout',
        '3m',
        '--lock-wait',
        '2m',
        'media',
        'retry',
        '--chat',
        'c',
        '--before',
        'yesterday',
        '--limit',
        '1',
        '--wait',
        '30s',
      ],
    ],
    [
      [
        '--store',
        STORE,
        '--events',
        '--json',
        '--timeout',
        '3m',
        '--lock-wait',
        '2m',
        'media',
        'retry',
        '--chat',
        'c',
        '--before',
        '2026-09-01',
        '--limit',
        '0',
        '--wait',
        '30s',
      ],
    ],
    [
      [
        '--store',
        STORE,
        '--events',
        '--json',
        '--timeout',
        '3m',
        '--lock-wait',
        '2m',
        'media',
        'retry',
        '--chat',
        'c',
        '--before',
        '2026-09-01',
        '--limit',
        '1000',
        '--wait',
        '30s',
      ],
    ],
    [['--store', STORE, '--json', 'media', 'retry']],
  ])('refuses %j before any process starts', (argv) => {
    expect(() => assertAllowed(argv)).toThrow(WacliError);
  });

  it('every spawn is one pinned shape against the account store, never quiet presence off', async () => {
    const { c, calls } = client({ stdout: ok({}) });
    await c.syncOnce();
    expect(calls[0]?.args).toEqual(['--store', STORE, ...WACLI_COMMANDS.syncOnce]);
    expect(calls[0]?.args).toContain('quiet');
  });
});

describe('the child environment', () => {
  it('carries no Brief secret and points HOME inside the private store', async () => {
    const { c, calls } = client({ stdout: ok({ authenticated: false }) });
    await c.status();
    const env = calls[0]?.options.env ?? {};
    expect(env).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: STORE_HOME,
      LANG: 'en_US.UTF-8',
      NO_COLOR: '1',
      WACLI_STORE_DIR: STORE,
      WACLI_DEVICE_LABEL: 'Brief',
    });
    expect(JSON.stringify(env)).not.toMatch(/sk-secret|LLMAPI|OAUTH|\/Users\/me/);
  });
  it('passes only WACLI_STUB_* fixture knobs through', async () => {
    const { c, calls } = client(
      { stdout: ok({ authenticated: false }) },
      { fixtureEnv: { WACLI_STUB_NOW: '1', ANTHROPIC_API_KEY: 'sk-x', PATH: '/evil' } },
    );
    await c.status();
    expect(calls[0]?.options.env).toMatchObject({ WACLI_STUB_NOW: '1', PATH: '/usr/bin:/bin' });
    expect(JSON.stringify(calls[0]?.options.env)).not.toContain('sk-x');
  });
});

describe('status', () => {
  it('reads the linked number', async () => {
    const { c } = client({
      stdout: ok({ authenticated: true, linked_jid: '15551234567@s.whatsapp.net', phone: '15551234567' }),
    });
    expect(await c.status()).toEqual({
      authenticated: true,
      linkedJid: '15551234567@s.whatsapp.net',
      phone: '15551234567',
    });
  });
  it('accepts only an authenticated canonical linked LID from the helper status', async () => {
    const { c } = client({
      stdout: ok({
        authenticated: true,
        linked_jid: '15551234567@s.whatsapp.net',
        linked_lid: '9988776655@lid',
      }),
    });
    await expect(c.status()).resolves.toEqual({
      authenticated: true,
      linkedJid: '15551234567@s.whatsapp.net',
      linkedLid: '9988776655@lid',
    });
    for (const linked_lid of ['9988776655:2@lid', '9988776655@s.whatsapp.net', 'owned-lid@lid', '']) {
      const { c: malformed } = client({
        stdout: ok({ authenticated: true, linked_jid: '15551234567@s.whatsapp.net', linked_lid }),
      });
      await expect(malformed.status()).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
    }
    const { c: unauthenticated } = client({
      stdout: ok({ authenticated: false, linked_jid: '15551234567@s.whatsapp.net', linked_lid: '9988776655@lid' }),
    });
    await expect(unauthenticated.status()).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
  });
  it('rejects a malformed envelope', async () => {
    const { c } = client({ stdout: 'not json\n' });
    await expect(c.status()).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
  });
});

describe('sync', () => {
  it('reports a revoked device as link lost', async () => {
    const { c } = client({ stderr: [ev('connected'), ev('logged_out', { reason: 'removed' })], stdout: ok({}) });
    await expect(c.syncOnce()).rejects.toBeInstanceOf(WhatsappLinkLostError);
  });
  it('maps an unpaired store and a held lock to codes', async () => {
    await expect(
      client({
        stderr: [ev('error', { message: 'not authenticated; run `wacli auth`' })],
        stdout: fail('not authenticated'),
        code: 1,
      }).c.syncOnce(),
    ).rejects.toMatchObject({ code: 'whatsapp-not-linked' });
    await expect(
      client({
        stderr: [ev('error', { message: 'store is locked (another wacli is running?): store locked' })],
        code: 1,
      }).c.syncOnce(),
    ).rejects.toMatchObject({ code: 'whatsapp-store-locked' });
  });
  it('never puts helper text in the error', async () => {
    const { c } = client({
      stderr: [
        ev('error', { message: 'dial tcp: lookup web.whatsapp.com: no such host; chat 4915@s.whatsapp.net "hello"' }),
      ],
      code: 1,
    });
    const err = (await c.syncOnce().catch((e: unknown) => e)) as WacliError;
    expect(err.code).toBe('whatsapp-unreachable');
    expect(err.message).toBe('whatsapp-unreachable');
  });
  it('parses an event whose value holds U+2028 without splitting it', async () => {
    const seen: string[] = [];
    const line = `${JSON.stringify({ event: 'history_sync', data: { name: 'Fam ily ' }, ts: 1 })}\n`;
    const { c } = client({ stderr: [line.slice(0, 20), line.slice(20)], stdout: ok({}) });
    await c.syncOnce({ onEvent: (e) => seen.push(String(e.data?.name)) });
    expect(seen).toEqual(['Fam ily ']);
  });
  it('fails a malformed event line', async () => {
    const { c } = client({ stderr: ['{"event":\n'], stdout: ok({}) });
    await expect(c.syncOnce()).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
  });
  it('kills and reaps a stalled child', async () => {
    const { c, calls } = client({ stderr: [ev('connected')], hang: true }, { stallMs: 30 });
    await expect(c.syncOnce()).rejects.toMatchObject({ code: 'whatsapp-helper-stalled' });
    expect(calls[0]?.killed).toContain('SIGTERM');
  });
  it('stops on cancel', async () => {
    const abort = new AbortController();
    const { c, calls } = client({ hang: true });
    const run = c.syncOnce({ signal: abort.signal });
    setTimeout(() => abort.abort(), 10);
    await expect(run).rejects.toMatchObject({ code: 'whatsapp-cancelled' });
    expect(calls[0]?.killed).toContain('SIGTERM');
  });
  it('reports a missing binary', async () => {
    const spawnFn: WacliSpawnFn = () => {
      const child = new EventEmitter() as ChildProcess;
      setImmediate(() => {
        child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
        child.emit('close', null);
      });
      return child;
    };
    const c = new WacliClient({ binaryPath: '/missing', storeDir: STORE, spawnFn });
    await expect(c.syncOnce()).rejects.toMatchObject({ code: 'whatsapp-helper-missing' });
  });
});

describe('pairing', () => {
  it('hands each code to the caller only', async () => {
    const codes: string[] = [];
    const { c } = client({
      stderr: [
        ev('auth_starting'),
        ev('qr_code', { code: '2@abc' }),
        ev('qr_code', { code: '2@def' }),
        ev('connected'),
      ],
    });
    await c.pair({
      onEvent: (e) => {
        if (e.event === 'qr_code') codes.push(String(e.data?.code));
      },
    });
    expect(codes).toEqual(['2@abc', '2@def']);
  });
  it('never writes a pairing code to any log sink', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => undefined),
    );
    const { c } = client({
      stderr: [ev('qr_code', { code: '2@SECRETCODE' }), 'panic: 2@SECRETCODE\n', ev('connected')],
    });
    await c.pair({});
    for (const spy of spies) {
      expect(JSON.stringify(spy.mock.calls)).not.toContain('SECRETCODE');
      spy.mockRestore();
    }
  });
  it('maps a passkey demand', async () => {
    const { c } = client({ stderr: [ev('error', { message: 'WhatsApp requested passkey verification' })], code: 1 });
    await expect(c.pair({})).rejects.toMatchObject({ code: 'whatsapp-passkey-required' });
  });
});

describe('history backfill', () => {
  it('reads the stop reason and counts', async () => {
    const { c, calls } = client({
      stderr: [
        ev('backfill_requesting', { chat_jid: 'x' }),
        ev('backfill_stopped', { reason: 'start_of_history_reached' }),
      ],
      stdout: ok({ chat: 'x', requests_sent: 2, responses_seen: 2, messages_added: 140, messages_synced: 140 }),
    });
    expect(await c.historyBackfill('120363@g.us', 500)).toEqual({
      stop: 'start-of-history',
      requestsSent: 2,
      messagesAdded: 140,
    });
    expect(calls[0]?.args).toContain('100');
  });
});

describe('classifyHelperError', () => {
  it('maps media failures', () => {
    expect(classifyHelperError('media exceeds 100 MiB limit')).toBe('whatsapp-media-over-limit');
    expect(classifyHelperError('download failed: HTTP 404')).toBe('whatsapp-media-expired');
    expect(classifyHelperError('download failed with status code 410')).toBe('whatsapp-media-expired');
    expect(classifyHelperError('download failed with status code 403')).toBe('whatsapp-media-expired');
  });

  it("reports one message's re-upload outcome, and not-requested when wacli did not reach it", async () => {
    const outcomes = [
      { chat_jid: 'c@s.whatsapp.net', msg_id: 'M2', status: 'recovered', path: '/s/media/x' },
      { chat_jid: 'c@s.whatsapp.net', msg_id: 'M1', status: 'not_on_phone' },
    ];
    const { c, calls } = client({
      stdout: ok({ requested: 2, recovered: 1, not_on_phone: 1, no_response: 0, failed: 0, outcomes }),
    });
    expect(await c.mediaRetry('c@s.whatsapp.net', 'M1', { before: '2026-09-02', limit: 2 })).toEqual({
      status: 'not_on_phone',
      path: null,
    });
    expect(calls[0]?.args).toEqual([
      '--store',
      STORE,
      '--events',
      '--json',
      '--timeout',
      '3m',
      '--lock-wait',
      '2m',
      'media',
      'retry',
      '--chat',
      'c@s.whatsapp.net',
      '--before',
      '2026-09-02',
      '--limit',
      '2',
      '--wait',
      '30s',
    ]);
    expect(await c.mediaRetry('c@s.whatsapp.net', 'M2', { before: '2026-09-02', limit: 2 })).toEqual({
      status: 'recovered',
      path: '/s/media/x',
    });
    const none = client({
      stdout: ok({ requested: 0, recovered: 0, not_on_phone: 0, no_response: 0, failed: 0, outcomes: null }),
    });
    expect(await none.c.mediaRetry('c@s.whatsapp.net', 'M9', { before: '2026-09-02', limit: 1 })).toEqual({
      status: 'not-requested',
      path: null,
    });
  });

  it('reads a failure envelope from stderr, where wacli v0.19.0 writes it (found on a real account)', async () => {
    const { c } = client({ stderr: [fail('download failed with status code 410')], code: 1 });
    await expect(c.mediaDownload('a@s.whatsapp.net', 'M1', '/tmp/x')).rejects.toMatchObject({
      code: 'whatsapp-media-expired',
    });
    // Beside events, with --events on.
    const both = client({ stderr: [ev('error', { message: 'store is locked' }), fail('store is locked')], code: 1 });
    await expect(both.c.status()).rejects.toMatchObject({ code: 'whatsapp-store-locked' });
  });
});

// erase-helper-cached-records: Delete from Brief's local erase of one message from the account's own store.
describe('eraseMessage', () => {
  const input = {
    protocolVersion: 1 as const,
    accountJid: '15550000099@s.whatsapp.net',
    storeBinding: 'binding-1',
    chatJid: '15550000001@s.whatsapp.net',
    messageId: '3EB0ABC',
  };
  it('runs the one pinned Brief shape with the identity on stdin and returns the confirmed erase', async () => {
    const { c, calls } = client({ stdout: '{"erased":true,"remaining":0,"checkpoint":"truncated"}\n' });
    expect(await c.eraseMessage(input)).toEqual({ erased: true, checkpoint: 'truncated' });
    expect(calls[0]?.args).toEqual(['--store', STORE, '--lock-wait', '30s', 'brief', 'erase-message']);
    expect(JSON.parse(calls[0]!.stdin)).toEqual(input);
    expect(assertAllowed(['--store', STORE, '--lock-wait', '30s', 'brief', 'erase-message'])).toBe('eraseMessage');
    expect(() => assertAllowed(['--store', STORE, 'brief', 'erase-message', '--chat', 'x'])).toThrow();
  });

  it('refuses anything but a confirmed empty store', async () => {
    expect(
      await client({ stdout: '{"erased":false,"remaining":0,"checkpoint":"busy"}\n' }).c.eraseMessage(input),
    ).toEqual({ erased: false, checkpoint: 'busy' });
    await expect(
      client({ stdout: '{"erased":true,"remaining":2,"checkpoint":"busy"}\n' }).c.eraseMessage(input),
    ).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
    await expect(client({ stdout: '', code: 1 }).c.eraseMessage(input)).rejects.toBeInstanceOf(WacliError);
    await expect(
      client({ stdout: '{"erased":true,"remaining":0,"checkpoint":"truncated"}\n{}\n' }).c.eraseMessage(input),
    ).rejects.toMatchObject({ code: 'whatsapp-helper-malformed' });
  });
});
