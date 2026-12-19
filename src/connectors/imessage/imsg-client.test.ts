import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import {
  ImsgClient,
  CapabilityError,
  ImsgProcessError,
  ImsgRpcError,
  ImsgTimeoutError,
  ALLOWED_METHODS,
  imsgSpawnOptions,
  type SpawnFn,
} from './imsg-client.js';

/**
 * Mock subprocess. The "child" exposes the same stdin/stdout/stderr
 * stream surface as a real spawn() return, plus a `respond()` test
 * helper that injects a JSON-RPC response line on stdout.
 */
function makeMockChild() {
  const stdout = new Readable({ read() {} });
  const stderr = new Readable({ read() {} });
  let lastStdin = '';
  const stdin = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lastStdin += chunk.toString('utf8');
      cb();
    },
  });
  const child = new EventEmitter() as EventEmitter & {
    stdin: Writable;
    stdout: Readable;
    stderr: Readable;
    exitCode: number | null;
    kill(sig?: string): boolean;
  };
  child.stdin = stdin;
  child.stdout = stdout;
  child.stderr = stderr;
  child.exitCode = null;
  child.kill = (_sig?: string) => {
    child.exitCode = 0;
    process.nextTick(() => child.emit('exit', 0));
    return true;
  };
  return {
    child,
    pushLine: (line: string) => stdout.push(line + '\n'),
    pushBytes: (bytes: Buffer) => stdout.push(bytes),
    pushStderr: (line: string) => stderr.emit('data', Buffer.from(line + '\n')),
    crash: (code: number | null) => {
      child.exitCode = code;
      child.emit('exit', code);
    },
    getLastStdin: () => lastStdin,
    clearStdin: () => {
      lastStdin = '';
    },
  };
}

describe('ImsgClient capability gate', () => {
  it('rejects write methods at runtime when capabilities=[read]', async () => {
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => makeMockChild().child as never,
      stderr: () => {},
    });
    await expect(client.request('send', {})).rejects.toBeInstanceOf(CapabilityError);
    await expect(client.request('react', {})).rejects.toBeInstanceOf(CapabilityError);
    await expect(client.request('edit', {})).rejects.toBeInstanceOf(CapabilityError);
  });

  it('send-only capability rejects read, watch, and other write methods', async () => {
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['send'] as const,
      spawnFn: () => makeMockChild().child as never,
      stderr: () => {},
    });
    expect(client.methodAllowed('send')).toBe(true);
    for (const method of ['chats.list', 'messages.history', 'watch.subscribe', 'react', 'edit']) {
      await expect(client.request(method, {})).rejects.toBeInstanceOf(CapabilityError);
    }
  });

  it('allows read methods when capabilities=[read]', async () => {
    const mock = makeMockChild();
    const spawnFn: SpawnFn = () => mock.child as never;
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn,
      stderr: () => {},
    });
    const p = client.request('chats.list', { limit: 5 });
    // Drive the response.
    await new Promise((r) => setImmediate(r));
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { chats: [] } }));
    await expect(p).resolves.toEqual({ chats: [] });
  });

  it('methodAllowed agrees with ALLOWED_METHODS map', () => {
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => makeMockChild().child as never,
      stderr: () => {},
    });
    for (const m of ALLOWED_METHODS.read) expect(client.methodAllowed(m)).toBe(true);
    for (const m of ALLOWED_METHODS.write) expect(client.methodAllowed(m)).toBe(false);
  });

  it('write-capability client allows write methods (future-proof)', () => {
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read', 'write'] as const,
      spawnFn: () => makeMockChild().child as never,
      stderr: () => {},
    });
    for (const m of ALLOWED_METHODS.write) expect(client.methodAllowed(m)).toBe(true);
  });
});

describe('ImsgClient JSON-RPC', () => {
  it('correlates interleaved responses by id', async () => {
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    const a = client.request('chats.list');
    const b = client.request('search', { q: 'foo' });
    await new Promise((r) => setImmediate(r));
    // Respond out of order.
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: 'B' }));
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'A' }));
    await expect(a).resolves.toBe('A');
    await expect(b).resolves.toBe('B');
  });

  it('rejects with error object when JSON-RPC error returned', async () => {
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    const p = client.request('chats.list');
    await new Promise((r) => setImmediate(r));
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'boom' } }));
    await expect(p).rejects.toThrow(/boom/);
  });

  it('keeps a JSON-RPC error code and data for classification, never in the message', async () => {
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    const p = client.request('chats.list');
    await new Promise((r) => setImmediate(r));
    mock.pushLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        error: { code: -32603, message: 'Internal error', data: 'private detail' },
      }),
    );
    const error = await p.catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ImsgRpcError);
    expect((error as ImsgRpcError).message).toBe('imsg error -32603: Internal error');
    expect((error as ImsgRpcError).rpcCode).toBe(-32603);
    expect((error as ImsgRpcError).rpcData).toBe('private detail');
    expect(Object.keys(error as object)).not.toContain('rpcData');
  });

  it('routes notifications to subscribers', async () => {
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    client.start();
    const handler = vi.fn();
    const unsubscribe = client.subscribe('watch.event', handler);
    await new Promise((r) => setImmediate(r));
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', method: 'watch.event', params: { msg: 'hi' } }));
    await new Promise((r) => setImmediate(r));
    expect(handler).toHaveBeenCalledWith({ msg: 'hi' });
    unsubscribe();
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', method: 'watch.event', params: { msg: 'after' } }));
    await new Promise((r) => setImmediate(r));
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('survives malformed JSON without dropping subsequent messages', async () => {
    const mock = makeMockChild();
    const stderrLog: string[] = [];
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: (l) => stderrLog.push(l),
    });
    const p = client.request('chats.list');
    await new Promise((r) => setImmediate(r));
    mock.pushLine('this is not json');
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'ok' }));
    await expect(p).resolves.toBe('ok');
    expect(stderrLog.some((l) => l.includes('malformed JSON'))).toBe(true);
  });

  it('does not split a response on U+2028/U+2029 inside a string', async () => {
    // JSON leaves both characters unescaped and imsg emits them raw.
    // node:readline counts them as line breaks, which cut a real
    // messages.history response in two and left its request pending forever
    // (e2e/increment-9.spec.ts timed out inside connectConnector('imessage')).
    const mock = makeMockChild();
    const stderrLog: string[] = [];
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: (l) => stderrLog.push(l),
    });
    const p = client.request('messages.history', { chat_id: 1 });
    await new Promise((r) => setImmediate(r));
    const text = 'moving out July 1. See you soon';
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { messages: [{ text }] } }));
    await expect(p).resolves.toEqual({ messages: [{ text }] });
    expect(stderrLog).toEqual([]);
  });

  it('reassembles lines delivered one byte at a time, multi-byte characters included', async () => {
    const mock = makeMockChild();
    const stderrLog: string[] = [];
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: (l) => stderrLog.push(l),
    });
    const a = client.request('chats.list');
    const b = client.request('chats.list');
    await new Promise((r) => setImmediate(r));
    const bytes = Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'café ☕ 🎉' }) +
        '\n' +
        JSON.stringify({ jsonrpc: '2.0', id: 2, result: 'two' }) +
        '\n',
      'utf8',
    );
    for (let i = 0; i < bytes.length; i++) mock.pushBytes(bytes.subarray(i, i + 1));
    await expect(a).resolves.toBe('café ☕ 🎉');
    await expect(b).resolves.toBe('two');
    expect(stderrLog).toEqual([]);
  });

  it('delivers a last response written without a trailing newline when stdout ends', async () => {
    // node:readline emitted a final unterminated line on close; onLines must too.
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    const p = client.request('chats.list');
    await new Promise((r) => setImmediate(r));
    mock.pushBytes(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, result: 'last words' }), 'utf8'));
    mock.child.stdout.push(null);
    await expect(p).resolves.toBe('last words');
  });

  it('a line from a helper that already exited reaches no subscriber', async () => {
    // readline was closed on exit; the replacement is the child-identity check.
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
      initialBackoffMs: 60_000,
    });
    client.start();
    const handler = vi.fn();
    client.subscribe('watch.event', handler);
    await new Promise((r) => setImmediate(r));

    mock.crash(1);
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', method: 'watch.event', params: { msg: 'late' } }));
    await new Promise((r) => setImmediate(r));
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('ImsgClient lifecycle', () => {
  it('restarts after a crash with exponential backoff', async () => {
    vi.useFakeTimers();
    try {
      let mockChild = makeMockChild();
      let spawnCount = 0;
      const spawnFn: SpawnFn = () => {
        spawnCount++;
        if (spawnCount > 1) {
          mockChild = makeMockChild();
        }
        return mockChild.child as never;
      };
      const client = new ImsgClient({
        binaryPath: '/fake/imsg',
        capabilities: ['read'] as const,
        spawnFn,
        stderr: () => {},
        initialBackoffMs: 100,
      });
      const p1 = client.request('chats.list');
      await Promise.resolve();
      // Crash the child mid-flight — the pending request must reject.
      mockChild.crash(1);
      await expect(p1).rejects.toBeInstanceOf(ImsgProcessError);
      // Backoff timer fires → new child spawned.
      await vi.advanceTimersByTimeAsync(100);
      expect(spawnCount).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up after maxRestarts and surfaces ImsgProcessError', async () => {
    vi.useFakeTimers();
    try {
      const childRefs: ReturnType<typeof makeMockChild>[] = [];
      const spawnFn: SpawnFn = () => {
        const m = makeMockChild();
        childRefs.push(m);
        return m.child as never;
      };
      const client = new ImsgClient({
        binaryPath: '/fake/imsg',
        capabilities: ['read'] as const,
        spawnFn,
        stderr: () => {},
        initialBackoffMs: 10,
        maxRestarts: 2,
      });
      client.start();
      // Crash, wait for restart, crash again — exceed maxRestarts.
      for (let i = 0; i < 3; i++) {
        const ref = childRefs[childRefs.length - 1];
        ref!.crash(1);
        await vi.advanceTimersByTimeAsync(10 * 2 ** i);
      }
      const p = client.request('chats.list');
      await expect(p).rejects.toThrow(/shutting down|crashed/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('kill() rejects pending requests and prevents new ones', async () => {
    const mock = makeMockChild();
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    const p = client.request('chats.list');
    await new Promise((r) => setImmediate(r));
    await client.kill();
    await expect(p).rejects.toThrow(/stopped/);
    await expect(client.request('chats.list')).rejects.toThrow(/shutting down/);
  });
});

describe('ImsgClient source-path options', () => {
  it('pins the read-only allowlist the source path relies on', () => {
    expect(ALLOWED_METHODS.read).toEqual([
      'chats.list',
      'messages.history',
      'messages.after',
      'watch.subscribe',
      'watch.unsubscribe',
      'search',
    ]);
  });

  it('passes --db so the helper reads the store Brief probed', () => {
    const seen: string[][] = [];
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      dbPath: '/tmp/probed/chat.db',
      spawnFn: (_b, args) => {
        seen.push([...args]);
        return makeMockChild().child as never;
      },
      stderr: () => {},
    });
    client.start();
    expect(seen).toEqual([['rpc', '--db', '/tmp/probed/chat.db']]);
  });

  it('rejects a hung request as a timeout, kills the helper and refuses later requests', async () => {
    const mock = makeMockChild();
    let kills = 0;
    const kill = mock.child.kill.bind(mock.child);
    mock.child.kill = (sig?: string) => {
      kills++;
      return kill(sig);
    };
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      requestTimeoutMs: 20,
      respawn: false,
      spawnFn: () => mock.child as never,
      stderr: () => {},
    });
    const hung = client.request('messages.history', { chat_id: 1 });
    await expect(hung).rejects.toBeInstanceOf(ImsgTimeoutError);
    expect(kills).toBe(1);
    await expect(client.request('chats.list', {})).rejects.toThrow('shutting down');
  });

  // Value: protects=1 chat that the helper does not answer for does not end the source's run
  // (make-source-imports-resilient 15.3); fails_when=the client refuses every request after 1 deadline, or a late line
  // or exit of the stopped helper settles a request of the new one; why_new=task 15.3; seam=spawnFn
  it('starts a new helper for the next request after a deadline, when the source path asks for it', async () => {
    const mocks: Array<ReturnType<typeof makeMockChild>> = [];
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      requestTimeoutMs: 20,
      respawn: false,
      restartAfterTimeout: true,
      spawnFn: () => {
        const mock = makeMockChild();
        mocks.push(mock);
        return mock.child as never;
      },
      stderr: () => {},
    });
    const hung = client.request('messages.history', { chat_id: 1 });
    await expect(hung).rejects.toMatchObject({ name: 'ImsgTimeoutError', code: 'imessage-unavailable' });
    const next = client.request('chats.list', {});
    await new Promise((r) => setImmediate(r));
    expect(mocks).toHaveLength(2);
    // The stopped helper's exit and late line settle nothing of the new helper.
    mocks[0]!.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { chats: ['late'] } }));
    mocks[0]!.crash(0);
    mocks[1]!.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 2, result: { chats: [] } }));
    await expect(next).resolves.toEqual({ chats: [] });
  });

  it('fails in-flight requests on an unexpected exit and never respawns mid-operation', async () => {
    const mock = makeMockChild();
    let spawns = 0;
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      respawn: false,
      initialBackoffMs: 1,
      spawnFn: () => {
        spawns++;
        return mock.child as never;
      },
      stderr: () => {},
    });
    const p = client.request('messages.history', { chat_id: 1 });
    await new Promise((r) => setImmediate(r));
    mock.crash(3);
    await expect(p).rejects.toBeInstanceOf(ImsgProcessError);
    await new Promise((r) => setTimeout(r, 20));
    expect(spawns).toBe(1);
    await expect(client.request('chats.list', {})).rejects.toThrow('shutting down');
  });

  it('never writes message content into diagnostics for a malformed line', async () => {
    const mock = makeMockChild();
    const lines: string[] = [];
    const client = new ImsgClient({
      binaryPath: '/fake/imsg',
      capabilities: ['read'] as const,
      spawnFn: () => mock.child as never,
      stderr: (l) => lines.push(l),
    });
    const p = client.request('chats.list', {});
    await new Promise((r) => setImmediate(r));
    mock.pushLine('{"text":"private words" BROKEN');
    mock.pushLine(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { chats: [] } }));
    await expect(p).resolves.toEqual({ chats: [] });
    expect(lines.join('\n')).not.toContain('private words');
    expect(lines.join('\n')).toContain('malformed JSON');
  });
});

// Value: protects=gate-dev-switches-at-build-time decision 6 (review: imsg inherited Brief's whole environment);
// fails_when=imsg, which runs under Full Disk Access, receives a secret from the launching shell, or the fixture
// stub loses its IMSG_STUB_* knobs.
describe('imsgSpawnOptions', () => {
  const env = { PATH: '/usr/bin', HOME: '/Users/x', ANTHROPIC_API_KEY: 'sk-ant-secret', IMSG_STUB_SEND_STATE: '/s' };

  it('gives imsg a minimal environment with the stub knobs', () => {
    expect(imsgSpawnOptions(false, env)).toEqual({
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { PATH: '/usr/bin', HOME: '/Users/x', IMSG_STUB_SEND_STATE: '/s' },
    });
  });

  it('keeps the process group for a sending client', () => {
    expect(imsgSpawnOptions(true, env)).toMatchObject({ detached: true, env: { PATH: '/usr/bin' } });
    expect(imsgSpawnOptions(true, env).env).not.toHaveProperty('ANTHROPIC_API_KEY');
  });
});
