import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { startOwnedProcess } from '../src/shared/node/ownedProcess';
import { SlacrawlClient } from '../src/connectors/slack/slacrawl-client';
import { createSlacrawlDb } from '../src/connectors/slack/testing/slacrawlDb';

const require = createRequire(import.meta.url);
const lock = JSON.parse(readFileSync(new URL('../slacrawl.lock.json', import.meta.url), 'utf8')) as {
  sha256: string;
  artifacts?: Record<string, { binaryRelativePath: string; executableSha256: string; target: string }>;
};
const executable = fileURLToPath(new URL('../resources/slacrawl/slacrawl.exe', import.meta.url));
const native = process.platform === 'win32' && process.arch === 'arm64';
const directories: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function temporary(): string {
  const directory = mkdtempSync(join(tmpdir(), 'brief-slacrawl-contract-'));
  directories.push(directory);
  return directory;
}
async function run(home: string, args: string[], api?: string, input = '') {
  const owner = startOwnedProcess({
    file: executable,
    args: ['brief', ...args, ...(api ? ['--api-url', api] : [])],
    cwd: home,
    env: {
      SystemRoot: process.env.SystemRoot,
      WINDIR: process.env.WINDIR,
      PATH: join(process.env.SystemRoot!, 'System32'),
      HOME: home,
      USERPROFILE: home,
      APPDATA: home,
      LOCALAPPDATA: home,
      TEMP: home,
      TMP: home,
      ...(api ? { SLACK_TOKEN: 'xoxc-local-contract', SLACK_COOKIE: 'xoxd-local-contract' } : {}),
    },
  });
  if (!owner.child.stdout || !owner.child.stderr || !owner.child.stdin) {
    await owner.terminate();
    throw new Error('native helper pipes missing');
  }
  let stdout = '',
    stderr = '';
  owner.child.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  owner.child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  owner.child.stdin.end(input);
  const timer = setTimeout(() => {
    void owner.terminate();
  }, 15000);
  try {
    const result = await owner.result;
    expect(result.error, stderr).toBeUndefined();
    return {
      code: result.code,
      events: stdout
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    };
  } finally {
    clearTimeout(timer);
  }
}
async function endpoint(accept: (method: string) => unknown): Promise<string> {
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(accept(new URL(request.url!, 'http://localhost').pathname.split('/').at(-1)!)));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/';
}
it('requires a distinct Windows ARM64 Brief fork artifact while retaining the Mac trust anchor', () => {
  expect(lock.sha256).toBe('41c85a3b06fd67e6a784bff340dd121f2d488f74515f4b7a36e7788731cb616d');
  expect(lock.artifacts?.['win32-arm64']).toMatchObject({ binaryRelativePath: 'slacrawl.exe', target: 'win32-arm64' });
  expect(lock.artifacts?.['win32-arm64']?.executableSha256).toMatch(/^[a-f0-9]{64}$/);
  // add-emoji-reactions-and-picker: the macOS helper moves to brief-v0.2.9 (extension 7); the Windows build stays the
  // 0.2.6 source build at extension 5, which has no reaction commands.
  expect(lock.artifacts?.['win32-arm64']?.executableSha256).toBe(
    '6f4f366d56a3bb1fdfe8717180eace0ce98613754fb9792a03104ccf2a3b3290',
  );
});
it.runIf(native)('verifies actual native Brief fork bytes before accepting command or store contracts', () => {
  const { requireArm64 } = require('../scripts/windows/native-artifact.cjs');
  expect(requireArm64(executable)).toMatchObject({
    arch: 'arm64',
    sha256: lock.artifacts?.['win32-arm64']?.executableSha256,
  });
});
it.runIf(native)(
  'parses every app command and read-yield flag in the native exe with a local HTTP fixture and system-only PATH',
  async () => {
    const home = temporary(),
      db = join(home, 'slacrawl.db');
    expect(await run(home, ['init-store', '--db', db])).toMatchObject({
      code: 0,
      events: [{ event: 'done', ext_version: 5 }],
    });
    const api = await endpoint(() => ({ ok: false, error: 'invalid_auth' }));
    const conversations = join(home, 'conversations.json'),
      threads = join(home, 'threads.json');
    writeFileSync(conversations, '[{"id":"C1","since":""}]');
    writeFileSync(threads, '[{"conversation":"C1","thread_ts":"1700000000.000001","since":""}]');
    const commands: [string, string[]][] = [
      ['auth-test', []],
      ['auth-signout', []],
      ['boot', ['--rpm-meta', '60']],
      ['counts', ['--rpm-meta', '60']],
      ['suggest', ['--since-days', '365', '--rpm-search', '60', '--rpm-meta', '60']],
      ['sync', ['--conversations-file', conversations, '--rpm-history', '60', '--rpm-meta', '60']],
      ['files-fetch', ['--file', 'F1', '--output', join(home, 'download'), '--rpm-files', '60']],
      ['threads', ['--rpm-meta', '60', '--until-ts', '1700000000.000001']],
      ['replies', ['--threads-file', threads, '--rpm-history', '60', '--rpm-meta', '60']],
      ['sweep', ['--conversations-file', conversations, '--rpm-search', '60']],
      ['send', ['--request-stdin']],
      ['send-status', ['--request-stdin']],
    ];
    for (const [command, flags] of commands) {
      const result = await run(home, [command, '--db', db, ...flags], api);
      expect(result.events[0], command).toMatchObject({
        event: 'start',
        command,
        version: '0.2.6-brief',
        ext_version: 5,
      });
      if (['boot', 'counts', 'suggest', 'sync', 'threads', 'replies', 'sweep'].includes(command)) {
        const yielding = await run(home, [command, '--db', db, ...flags, '--yield-file', join(home, 'yield')], api);
        expect(yielding.events[0], command + ' yield').toMatchObject({ event: 'start', command });
      }
    }
  },
  30000,
);
it.runIf(native)(
  'keeps repeated uncertain send lookups read-only in the native store',
  async () => {
    const home = temporary(),
      dbPath = join(home, 'slacrawl.db'),
      methods: string[] = [];
    expect((await run(home, ['init-store', '--db', dbPath])).code).toBe(0);
    const db = new Database(dbPath);
    try {
      db.exec("INSERT INTO brief_self(id,team_id,user_id,updated_at) VALUES(1,'T1','U1','now')");
      expect(db.prepare('SELECT version FROM brief_ext').get()).toEqual({ version: 5 });
    } finally {
      db.close();
    }
    const api = await endpoint((method) => {
      methods.push(method);
      if (method === 'auth.test') return { ok: true, team_id: 'T1', user_id: 'U1' };
      if (method === 'conversations.history') return { ok: true, messages: [], has_more: false };
      return { ok: false, error: 'unexpected_method' };
    });
    const request = {
      team_id: 'T1',
      self_id: 'U1',
      conversation_id: 'C1',
      thread_ts: null,
      client_message_id: '11111111-1111-4111-8111-111111111111',
      ts: '1700000000.000001',
      dispatched_at: 1700000000000,
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(
        await run(home, ['send-status', '--db', dbPath, '--request-stdin'], api, JSON.stringify(request)),
      ).toMatchObject({
        code: 0,
        events: [
          { event: 'start', command: 'send-status' },
          { event: 'done', send_status: { state: 'not-found' } },
        ],
      });
    }
    expect(methods).toEqual(['auth.test', 'conversations.history', 'auth.test', 'conversations.history']);
    const read = new Database(dbPath, { readonly: true });
    try {
      expect(read.prepare('SELECT count(*) AS count FROM brief_send_ledger').get()).toEqual({ count: 0 });
    } finally {
      read.close();
    }
  },
  30000,
);
// add-emoji-reactions-and-picker: the Windows build (extension 5) has no reaction commands, so reactions are
// unavailable there while reading and text sending stay as they are.
it('refuses a reaction on a store that the Windows build wrote, before a process starts', async () => {
  const home = temporary(),
    storeDir = join(home, 'store'),
    db = createSlacrawlDb(storeDir);
  db.exec('DROP TABLE brief_emoji; UPDATE brief_ext SET version = 5 WHERE id = 1');
  db.close();
  const spawned: string[][] = [];
  const client = new SlacrawlClient({
    binaryPath: executable,
    storeDir,
    session: { token: 'xoxc-local-contract', cookie: 'xoxd-local-contract' },
    spawnFn: (_file, args) => {
      spawned.push([...args]);
      throw new Error('no process may start');
    },
  });
  const request = {
    teamId: 'T1',
    selfId: 'U1',
    conversationId: 'C1',
    messageTs: '1700000000.000001',
    name: '+1',
    action: 'add' as const,
    requestId: '11111111-1111-4111-8111-111111111111',
    authorizationId: '22222222-2222-4222-8222-222222222222',
  };
  expect(await client.react(request)).toEqual({ state: 'rejected', code: 'reactions-unsupported' });
  expect(await client.reactionStatus(request)).toEqual({ state: 'unavailable' });
  expect(spawned).toEqual([]);
});
it.runIf(native)(
  'has no reaction command in the native exe, and asks Slack nothing for one',
  async () => {
    const home = temporary(),
      dbPath = join(home, 'slacrawl.db'),
      methods: string[] = [];
    expect((await run(home, ['init-store', '--db', dbPath])).code).toBe(0);
    const api = await endpoint((method) => {
      methods.push(method);
      return { ok: true };
    });
    for (const command of ['react', 'reaction-status']) {
      const result = await run(home, [command, '--db', dbPath, '--request-stdin'], api, '{}');
      expect(result.code, command).not.toBe(0);
      expect(
        result.events.some((e) => e.event === 'done'),
        command,
      ).toBe(false);
    }
    expect(methods).toEqual([]);
  },
  30000,
);
