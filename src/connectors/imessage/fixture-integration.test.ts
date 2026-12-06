// POSIX integration stays macOS-only; native Node corpus parity and pure protocol tests run on Windows.
/**
 * Integration test: spawn the real seeds/imsg-fixture/imsg-stub.sh
 * fixture as a subprocess and drive the full ImsgClient + connector
 * stack against it. Catches wiring breakage that pure unit tests with
 * mocked subprocesses would miss — JSON-RPC framing, line-delimited
 * parsing, schema match between fixture output and connector mapper.
 *
 * If this test starts failing on someone's machine, the chain of
 * suspects is:
 *   1. The fixture stub itself doesn't exist or is non-executable.
 *   2. The fixture's JSON output is malformed or schema-drifted.
 *   3. ImsgClient's framer broke.
 *
 * All four are bugs we want to catch BEFORE we get to a real imsg
 * binary that needs FDA + a granted permission to run.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ImsgClient, type SpawnFn } from './imsg-client.js';
import { spawnOwned } from '../../shared/node/ownedProcess.js';

const FIXTURE_PATH = resolve(__dirname, '..', '..', '..', 'seeds', 'imsg-fixture', 'imsg-stub.sh');

let stateDir: string;
beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), 'imsg-fixture-test-'));
});
afterEach(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe('imsg fixture integration', () => {
  it.runIf(process.platform === 'darwin')(
    'ImsgClient → fixture → chats.list round-trips real JSON-RPC over stdio',
    async () => {
      const client = new ImsgClient({
        binaryPath: FIXTURE_PATH,
        capabilities: ['read'] as const,
        stderr: () => {},
      });
      try {
        const result = (await client.request('chats.list', { limit: 5 })) as {
          chats: { id: number; guid: string }[];
        };
        expect(result.chats.length).toBeGreaterThanOrEqual(2);
        expect(result.chats[0]!.guid).toMatch(/iMessage/);
      } finally {
        await client.kill();
      }
    },
  );

  it('capability gate rejects write methods even with a live fixture', async () => {
    const client = new ImsgClient({
      binaryPath: FIXTURE_PATH,
      capabilities: ['read'] as const,
      stderr: () => {},
    });
    try {
      await expect(client.request('send', { to: 'x', text: 'y' })).rejects.toThrow(/not allowed under capabilities/);
    } finally {
      await client.kill();
    }
  });
});

describe('shared fixture corpus: spawned stub and in-process fake', () => {
  const NOW = Date.parse('2026-09-19T12:00:00.000Z');
  const requests: Array<[string, Record<string, unknown>]> = [
    ['chats.list', {}],
    ['chats.list', { limit: 100000 }],
    ['messages.history', { chat_id: 3, limit: 2, attachments: true }],
    [
      'messages.history',
      {
        chat_id: 5,
        start: new Date(NOW - 40 * 3600e3).toISOString(),
        end: new Date(NOW - 25 * 3600e3).toISOString(),
        limit: 5,
      },
    ],
    ['messages.history', { chat_id: 1, attachments: false }],
  ];
  it('adds the reference Messages conversation only for the opt-in source timeline scenario', async () => {
    const { buildImsgCorpus } = await import('./fixture-core.mjs');
    const ordinary = buildImsgCorpus({ now: NOW });
    const reference = buildImsgCorpus({ now: NOW, scenario: 'source-timeline-reference' });
    expect(ordinary.chats.some((chat) => chat.name === 'Jonas Berg')).toBe(false);
    expect(reference.chats.find((chat) => chat.name === 'Jonas Berg')).toMatchObject({
      id: 90,
      service: 'iMessage',
      is_group: false,
    });
    const messages = reference.history.get(90) ?? [];
    expect(messages.map((message) => message.text)).toEqual([
      'See you on Saturday.',
      'Thanks. See you there!',
      'Here’s where we’re meeting.',
    ]);
    expect(messages[2]?.attachments).toEqual([
      expect.objectContaining({ transfer_name: 'meeting-map.png', mime_type: 'image/png', missing: false }),
    ]);
    expect(messages[1]?.reactions).toEqual([expect.objectContaining({ emoji: '👍' })]);
    expect(messages[2]?.created_at.slice(0, 10)).toBe('2026-11-13');
  });
  it.runIf(process.platform === 'darwin')(
    'answers every request identically, so unit and e2e runs see the same data',
    async () => {
      const { createImessageFixture } = await import('./test-fixtures.js');
      const answers = async (client: ImsgClient<'read'>): Promise<unknown[]> => {
        const out: unknown[] = [];
        for (const [method, params] of requests) out.push(await client.request(method, params));
        await client.kill();
        return out;
      };
      process.env.IMSG_STUB_SCENARIO = 'default';
      process.env.IMSG_STUB_NOW = String(NOW);
      try {
        const stub = await answers(
          new ImsgClient({ binaryPath: FIXTURE_PATH, capabilities: ['read'] as const, stderr: () => {} }),
        );
        const fake = await answers(
          new ImsgClient({
            binaryPath: '/unused',
            capabilities: ['read'] as const,
            stderr: () => {},
            spawnFn: createImessageFixture({ now: NOW }).spawnFn,
          }),
        );
        expect(stub).toEqual(fake);
        expect((stub[0] as { chats: unknown[] }).chats).toHaveLength(20);
        expect((stub[1] as { chats: unknown[] }).chats.length).toBeGreaterThan(20);
      } finally {
        delete process.env.IMSG_STUB_NOW;
      }
    },
  );

  // Value: protects=the WS-02 UAT "a message arrives during Mark all read" control: under IMSG_STUB_SCENARIO=later-arrival
  // both fakes add one incoming chat-1 message, FX-LATE-0001, at the corpus anchor, and the default corpus never holds
  // it (existing specs count it); fails_when=the scenario is missing, the two fakes disagree, or the message leaks into
  // the default corpus; why_new=complete-uat-ws02-inbox-unread-attention D9
  it('later-arrival adds FX-LATE-0001 only under that scenario', async () => {
    const { createImessageFixture } = await import('./test-fixtures.js');
    const history = async (client: ImsgClient<'read'>) => {
      try {
        const result = (await client.request('messages.history', { chat_id: 1 })) as {
          messages: Array<{ guid: string; created_at: string; is_from_me: boolean; sender: string; chat_id: number }>;
        };
        return result.messages;
      } finally {
        await client.kill();
      }
    };
    const nativeSpawn: SpawnFn = (_binary, args) =>
      spawnOwned(process.execPath, [FIXTURE_PATH.replace(/\.sh$/, '.mjs'), ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }) as ReturnType<SpawnFn>;
    const stub = () =>
      history(
        new ImsgClient({
          binaryPath: FIXTURE_PATH,
          capabilities: ['read'] as const,
          stderr: () => {},
          respawn: false,
          ...(process.platform === 'win32' ? { spawnFn: nativeSpawn } : {}),
        }),
      );
    const fake = (scenario: 'default' | 'later-arrival') =>
      history(
        new ImsgClient({
          binaryPath: '/unused',
          capabilities: ['read'] as const,
          stderr: () => {},
          spawnFn: createImessageFixture({ now: NOW, scenario }).spawnFn,
        }),
      );
    process.env.IMSG_STUB_NOW = String(NOW);
    try {
      process.env.IMSG_STUB_SCENARIO = 'later-arrival';
      const later = await stub();
      expect(later).toEqual(await fake('later-arrival'));
      expect(later[0]).toMatchObject({
        guid: 'FX-LATE-0001',
        chat_id: 1,
        created_at: new Date(NOW).toISOString(),
        is_from_me: false,
        sender: '+14155551234',
      });
      expect(later.filter((m) => m.guid === 'FX-LATE-0001')).toHaveLength(1);
      process.env.IMSG_STUB_SCENARIO = 'default';
      const plain = await stub();
      expect(plain).toEqual(await fake('default'));
      expect(plain.map((m) => m.guid)).not.toContain('FX-LATE-0001');
      expect(later.slice(1)).toEqual(plain);
    } finally {
      process.env.IMSG_STUB_SCENARIO = 'default';
      delete process.env.IMSG_STUB_NOW;
    }
  });

  // Value: protects=the WS-07 UAT media corpus for iMessage: under IMSG_STUB_SCENARIO=media both fakes add the chat
  // "UAT media" whose attachments are the declared corpus files, in order, with their readable names (the report.pdf
  // pair included), MIME and UTI, and one original absent from Messages; fails_when=the scenario is missing, the fakes
  // disagree, a reported path's bytes differ from the declared file, or the chat leaks into the default corpus;
  // why_new=complete-uat-ws07-readers-media-calendar D2 (task 1.4)
  it('media adds the declared corpus attachments only under that scenario', async () => {
    const { createImessageFixture } = await import('./test-fixtures.js');
    const { createHash } = await import('node:crypto');
    const mediaRoot = resolve(__dirname, '..', 'testing', 'media');
    const declared = (
      JSON.parse(readFileSync(join(mediaRoot, 'acquisition.json'), 'utf8')) as {
        imessage: {
          chat: string;
          attachments: Array<{ file: string | null; filename: string; mime: string; outcome: string }>;
        };
      }
    ).imessage;
    const UTI: Record<string, string> = {
      'image/jpeg': 'public.jpeg',
      'video/mp4': 'public.mpeg-4',
      'audio/mp4': 'com.apple.m4a-audio',
      'application/pdf': 'com.adobe.pdf',
    };
    type Attachment = {
      filename: string;
      transfer_name: string;
      uti: string;
      mime_type: string;
      total_bytes: number;
      original_path: string;
      missing: boolean;
    };
    const read = async (client: ImsgClient<'read'>) => {
      try {
        const { chats } = (await client.request('chats.list', { limit: 100000 })) as {
          chats: Array<{ id: number; name: string }>;
        };
        const chat = chats.find((c) => c.name === declared.chat);
        if (!chat) return { chats, chat: undefined, messages: [] };
        const { messages } = (await client.request('messages.history', {
          chat_id: chat.id,
          attachments: true,
        })) as { messages: Array<{ guid: string; chat_name: string; attachments: Attachment[] }> };
        return { chats, chat, messages };
      } finally {
        await client.kill();
      }
    };
    const nativeSpawn: SpawnFn = (_binary, args) =>
      spawnOwned(process.execPath, [FIXTURE_PATH.replace(/\.sh$/, '.mjs'), ...args], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      }) as ReturnType<SpawnFn>;
    const stub = () =>
      read(
        new ImsgClient({
          binaryPath: FIXTURE_PATH,
          capabilities: ['read'] as const,
          stderr: () => {},
          respawn: false,
          ...(process.platform === 'win32' ? { spawnFn: nativeSpawn } : {}),
        }),
      );
    const fake = (scenario: 'default' | 'media') =>
      read(
        new ImsgClient({
          binaryPath: '/unused',
          capabilities: ['read'] as const,
          stderr: () => {},
          spawnFn: createImessageFixture({ now: NOW, scenario }).spawnFn,
        }),
      );
    const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
    process.env.IMSG_STUB_NOW = String(NOW);
    try {
      process.env.IMSG_STUB_SCENARIO = 'media';
      const media = await stub();
      expect(media).toEqual(await fake('media'));
      expect(media.chat, 'the media chat').toBeDefined();
      expect(media.messages.every((m) => m.chat_name === declared.chat)).toBe(true);
      // History is newest first; the declaration is in reading order.
      const attachments = [...media.messages].reverse().flatMap((m) => m.attachments);
      expect(attachments).toHaveLength(declared.attachments.length);
      declared.attachments.forEach((entry, i) => {
        const got = attachments[i]!;
        expect(got.transfer_name, `attachment ${i}`).toBe(entry.filename);
        expect(got.mime_type, entry.filename).toBe(entry.mime);
        expect(got.uti, entry.filename).toBe(UTI[entry.mime]);
        if (entry.file === null) {
          expect(entry.outcome).toBe('source-missing');
          expect(got.missing).toBe(true);
          expect(existsSync(got.original_path)).toBe(false);
          return;
        }
        expect(got.missing, entry.filename).toBe(false);
        expect(got.total_bytes).toBe(readFileSync(join(mediaRoot, entry.file)).length);
        expect(sha(got.original_path), entry.file).toBe(sha(join(mediaRoot, entry.file)));
      });
      // The two report.pdf copies are different bytes under one readable name.
      const reports = attachments.filter((a) => a.transfer_name === 'report.pdf');
      expect(reports).toHaveLength(2);
      expect(sha(reports[0]!.original_path)).not.toBe(sha(reports[1]!.original_path));
      expect(new Set(attachments.map((a) => a.filename)).size).toBe(attachments.length);

      process.env.IMSG_STUB_SCENARIO = 'default';
      const plain = await stub();
      expect(plain).toEqual(await fake('default'));
      expect(plain.chat).toBeUndefined();
      // Additive: the default chats are all still there.
      expect(media.chats.filter((c) => c.id !== media.chat!.id).map((c) => c.id)).toEqual(plain.chats.map((c) => c.id));
    } finally {
      process.env.IMSG_STUB_SCENARIO = 'default';
      delete process.env.IMSG_STUB_NOW;
    }
  });

  it.runIf(process.platform === 'darwin')(
    'drives the typed source path end to end through the spawned stub, with --db passed through',
    async () => {
      const { open } = await import('../../db/index.js');
      const { activateImessage, IMESSAGE_FIXTURE_STORE } = await import('../../db/imessage/imessageAccounts.js');
      const { runImessageSource } = await import('../../main/imessageSourceDriver.js');
      const log = join(stateDir, 'argv.log');
      process.env.IMSG_STUB_SCENARIO = 'default';
      process.env.IMSG_STUB_LOG = log;
      const db = open(join(stateDir, 'db'));
      const client = new ImsgClient({
        binaryPath: FIXTURE_PATH,
        capabilities: ['read'] as const,
        stderr: () => {},
        dbPath: '/fixture/chat.db',
        respawn: false,
        requestTimeoutMs: 10_000,
      });
      try {
        const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
        const result = await runImessageSource(db, client, account, {
          region: 'US',
          signal: new AbortController().signal,
        });
        expect(result.walkComplete).toBe(true);
        expect((db.prepare('SELECT count(*) n FROM imessage_messages').get() as { n: number }).n).toBe(42);
        // Raw U+2028/U+2029 inside a JSON string did not split the reply.
        expect(
          (db.prepare("SELECT body FROM imessage_messages WHERE guid='FX-BBBB-0002'").get() as { body: string }).body,
        ).toBe('any updates?\u2028line two\u2029para two');
        expect(
          readFileSync(log, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l)),
        ).toEqual([['rpc', '--db', '/fixture/chat.db']]);
      } finally {
        delete process.env.IMSG_STUB_LOG;
        await client.kill();
        db.close();
      }
    },
  );
});

describe('per-part send outcomes (complete-uat-ws08-compose-sending D8)', () => {
  // Value: protects=the WS-08 mixed-batch controls: IMSG_STUB_SEND_SEQUENCE gives each send call its own outcome, in
  // order and across helper restarts, the last one repeating; fails_when=the stub ignores the sequence, restarts it per
  // process, or a refused name dispatches; why_new=complete-uat-ws08-compose-sending D8 (M02)
  it.runIf(process.platform === 'darwin')(
    'send sequence applies one outcome per part in order',
    async () => {
      const { createImessageSendClient, ImessageAutomationDeniedError } = await import('./send-client.js');
      const state = join(stateDir, 'native-history.json');
      process.env.IMSG_STUB_SEND_STATE = state;
      process.env.IMSG_STUB_SEND_SEQUENCE =
        'accept,post-native-exit,send-before-dispatch-fail,automation-denied,accept';
      const sent = (): number =>
        existsSync(state) ? (JSON.parse(readFileSync(state, 'utf8')) as { sends: unknown[] }).sends.length : 0;
      const outcomes: Array<[string, number]> = [];
      try {
        for (let call = 0; call < 6; call++) {
          // A fresh helper per part: the position must survive the process.
          const client = createImessageSendClient({ binaryPath: FIXTURE_PATH, dbPath: join(stateDir, 'chat.db') });
          try {
            const outcome = await client
              .sendPart({
                kind: 'text',
                target: { kind: 'direct', address: '+14155550123' },
                service: 'imessage',
                text: `part ${call}`,
              })
              .then(
                () => 'accepted',
                (error: unknown) => (error instanceof ImessageAutomationDeniedError ? 'denied' : 'refused'),
              );
            outcomes.push([outcome, sent()]);
          } finally {
            await client.close();
          }
        }
      } finally {
        delete process.env.IMSG_STUB_SEND_STATE;
        delete process.env.IMSG_STUB_SEND_SEQUENCE;
      }
      expect(outcomes).toEqual([
        ['accepted', 1],
        ['refused', 2], // post-native-exit: the native send ran, then the helper died.
        ['refused', 2], // before-dispatch-fail: nothing ran.
        ['denied', 2], // automation-denied: nothing ran, and the client proves it.
        ['accepted', 3],
        ['accepted', 4], // the last outcome repeats.
      ]);
    },
    30_000,
  );

  it("send-automation-denied refuses before dispatch with imsg's -1743 shape, and an unknown sequence name is refused", async () => {
    const { createImsgFixtureServer, AUTOMATION_DENIED } = await import('./fixture-core.mjs');
    const { ImsgRpcError } = await import('./imsg-client');
    const { classifySendFailure } = await import('./send-client');
    const send = JSON.stringify({
      jsonrpc: '2.0',
      id: 7,
      method: 'send',
      params: { to: '+14155550123', text: 'x', service: 'imessage', transport: 'applescript' },
    });
    for (const options of [{ scenario: 'send-automation-denied' as const }, { sendSequence: 'automation-denied' }]) {
      const server = createImsgFixtureServer({ now: 0, sendStatePath: '', ...options });
      const { lines } = await server.handle(send);
      const { error } = JSON.parse(lines[0]!) as { error: { code: number; message: string; data: string } };
      expect(JSON.parse(lines[0]!)).toMatchObject({ id: 7, error: AUTOMATION_DENIED });
      // The stub's denial is exactly what the send client classifies as a proven non-execution.
      expect(classifySendFailure(new ImsgRpcError(error.code, error.message, error.data))).toBe('automation-denied');
      expect(server.corpus.chats.some((chat) => chat.identifier === '+14155550123')).toBe(false);
    }
    expect(() => createImsgFixtureServer({ now: 0, sendStatePath: '', sendSequence: 'accept,teleport' })).toThrow(
      /teleport/,
    );
  });
});

describe('cancellation against the spawned helper', () => {
  it.runIf(process.platform === 'darwin')(
    'a cancelled import kills and reaps the helper promptly (measured)',
    async () => {
      const { open } = await import('../../db/index.js');
      const { activateImessage, IMESSAGE_FIXTURE_STORE } = await import('../../db/imessage/imessageAccounts.js');
      const { runImessageSpec } = await import('../../main/imessageSourceDriver.js');
      const { execFileSync } = await import('node:child_process');
      const log = join(stateDir, 'argv.log');
      process.env.IMSG_STUB_SCENARIO = 'slow';
      process.env.IMSG_STUB_DELAY_MS = '20000';
      process.env.IMSG_STUB_LOG = log;
      const db = open(join(stateDir, 'db'));
      try {
        const account = activateImessage(db, IMESSAGE_FIXTURE_STORE, 0);
        const abort = new AbortController();
        const run = runImessageSpec(
          db,
          {
            kind: 'imessage',
            sourceAccount: account,
            binaryPath: FIXTURE_PATH,
            chatDbPath: join(stateDir, 'probe-marker'),
            attachmentsRoot: join(stateDir, 'none'),
          },
          { signal: abort.signal, region: 'US', filesRoot: join(stateDir, 'files') },
        );
        while (!existsSync(log)) await new Promise((r) => setTimeout(r, 10));
        await new Promise((r) => setTimeout(r, 200));
        const started = performance.now();
        abort.abort();
        await expect(run).rejects.toThrow();
        const latencyMs = Math.round(performance.now() - started);
        console.log(JSON.stringify({ imessageCancellation: { latencyMs, helper: 'spawned stub, 20 s reply delay' } }));
        expect(latencyMs).toBeLessThan(2500);
        // No stub process is left behind for this run's marker path.
        const ps = execFileSync('ps', ['-ax', '-o', 'command']).toString();
        expect(ps.includes(join(stateDir, 'probe-marker'))).toBe(false);
      } finally {
        delete process.env.IMSG_STUB_DELAY_MS;
        delete process.env.IMSG_STUB_LOG;
        db.close();
      }
    },
    15_000,
  );
});
