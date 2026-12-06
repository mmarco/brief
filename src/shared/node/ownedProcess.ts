import { createServer, type Socket } from 'node:net';
import {
  spawn,
  type ChildProcess,
  type ChildProcessByStdio,
  type SpawnOptions,
  type SpawnOptionsWithStdioTuple,
  type SpawnOptionsWithoutStdio,
  type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { Readable, Writable } from 'node:stream';

export interface ProcessResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
}
interface Ownership {
  result: Promise<ProcessResult>;
  terminate: () => Promise<void>;
}
const owners = new WeakMap<ChildProcess, Ownership>();

export function workerBootstrapPath(): string {
  return createRequire(import.meta.url).resolve('brief-windows-process-host/bootstrap.cjs');
}

export function hostPath(): string {
  const installed = createRequire(import.meta.url).resolve('brief-windows-process-host/host.exe');
  const unpacked = installed.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return unpacked !== installed && existsSync(unpacked) ? unpacked : installed;
}

function observe(child: ChildProcess): { result: Promise<ProcessResult>; settled: () => boolean } {
  let done = false;
  let error: Error | undefined;
  const result = new Promise<ProcessResult>((resolve) => {
    child.on('error', (failure: Error) => {
      error = failure;
    });
    child.once('close', (code, signal) => {
      done = true;
      resolve({ code, signal, ...(error ? { error } : {}) });
    });
  });
  return { result, settled: () => done };
}

type OwnedSpawnOptions = SpawnOptions & { ownerHostPath?: string };

export function spawnOwned(
  file: string,
  args: readonly string[],
  options: SpawnOptionsWithoutStdio,
): ChildProcessWithoutNullStreams;
export function spawnOwned(
  file: string,
  args: readonly string[],
  options: SpawnOptionsWithStdioTuple<'ignore' | 'pipe', 'pipe', 'pipe'>,
): ChildProcessByStdio<Writable | null, Readable, Readable>;
export function spawnOwned(file: string, args: readonly string[], options: OwnedSpawnOptions): ChildProcess;
export function spawnOwned(file: string, args: readonly string[], options: OwnedSpawnOptions = {}): ChildProcess {
  const { ownerHostPath, ...spawnOptions } = options;
  if (process.platform !== 'win32') return spawn(file, [...args], spawnOptions);
  const host = ownerHostPath ?? hostPath(),
    event = 'Local\\BriefOwned-' + randomUUID();
  // Node must not handle AbortSignal by killing the owner ahead of job settlement.
  const pipeName = '\\\\.\\pipe\\BriefOwned-' + randomUUID();
  let status: { kind: 'EXIT' | 'ERROR'; code: number } | undefined;
  let channelError: Error | undefined;
  let statusSocket: Socket | undefined;
  let hostSpawnFailed = false;
  const statusServer = createServer((socket) => {
    statusSocket = socket;
    statusServer.close();
    let frame = '';
    socket.on('error', () => {
      channelError = new Error('owned-process-status-channel');
    });
    socket.on('data', (chunk: Buffer) => {
      if (status || channelError) return;
      frame += chunk.toString('ascii');
      if (frame.length > 64) {
        channelError = new Error('owned-process-status-frame');
        socket.destroy();
        return;
      }
      if (!frame.includes('\n')) return;
      const match = /^(EXIT|ERROR) ([0-9]{1,10})\r?\n$/.exec(frame);
      const code = Number(match?.[2]);
      if (!match || !Number.isSafeInteger(code) || code < 0 || code > 0xffffffff) {
        channelError = new Error('owned-process-status-frame');
        socket.destroy();
        return;
      }
      status = { kind: match[1] as 'EXIT' | 'ERROR', code };
      socket.end('A');
    });
  });
  statusServer.on('error', () => {
    channelError = new Error('owned-process-status-channel');
  });
  statusServer.listen({ path: pipeName, readableAll: false, writableAll: false });
  statusServer.unref();
  const { signal, ...forwarded } = spawnOptions;
  const child = spawn(host, [event, String(process.pid), pipeName, file, ...args], {
    ...forwarded,
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: false,
  });
  child.on('error', () => {
    hostSpawnFailed = true;
  });
  child.prependOnceListener('close', () => {
    statusSocket?.destroy();
    if (statusServer.listening) statusServer.close();
    if (hostSpawnFailed) return;
    if (status?.kind === 'ERROR') {
      const code =
        status.code === 2 || status.code === 3 ? 'ENOENT' : status.code === 5 ? 'EACCES' : 'OWNED_SPAWN_ERROR';
      child.emit('error', Object.assign(new Error('owned-helper-start-failed'), { code }));
    } else if (!status || channelError) {
      child.emit(
        'error',
        Object.assign(new Error('owned-process-status-unavailable'), { code: 'OWNED_HOST_PROTOCOL' }),
      );
    }
  });
  const watched = observe(child);
  const killHost = child.kill.bind(child);
  let stopping: Promise<void> | undefined;
  const terminate = (): Promise<void> => {
    stopping ??= (async () => {
      if (!watched.settled()) {
        const control = spawn(host, ['--cancel', event], { shell: false, windowsHide: true, stdio: 'ignore' });
        const outcome = await observe(control).result;
        if (outcome.code !== 0 && !watched.settled()) {
          // Losing the sole native owner also closes its non-inherited kill-on-close job.
          killHost('SIGKILL');
        }
      }
      await watched.result;
    })();
    return stopping;
  };
  child.kill = () => {
    void terminate();
    return true;
  };
  owners.set(child, { result: watched.result, terminate });
  const abort = (): void => {
    void terminate();
  };
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();
  void watched.result.then(() => signal?.removeEventListener('abort', abort));
  return child;
}

export function startOwnedProcess(options: {
  file: string;
  args: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Tooling may build the verified owner before npm ci creates its local package link. */
  ownerHostPath?: string;
  stdio?: 'inherit';
}): { child: ChildProcess; result: Promise<ProcessResult>; terminate: () => Promise<void> } {
  const child = spawnOwned(options.file, options.args, {
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.env ? { env: options.env } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.ownerHostPath ? { ownerHostPath: options.ownerHostPath } : {}),
    stdio: options.stdio ?? ['pipe', 'pipe', 'pipe'],
    shell: false,
  });
  const owned = owners.get(child);
  if (owned) return { child, ...owned };
  const watched = observe(child);
  return {
    child,
    result: watched.result,
    terminate: async () => {
      if (!watched.settled()) child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (!watched.settled()) child.kill('SIGKILL');
      }, 1000);
      try {
        await watched.result;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
