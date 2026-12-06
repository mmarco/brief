/**
 * In-process iMessage fixture for unit tests: a fake `imsg rpc` child answering
 * from the same corpus and responder as the spawned stub (fixture-core.mjs).
 * Never used by main; the app's fixture mode spawns seeds/imsg-fixture/imsg-stub.sh.
 */
import { EventEmitter } from 'node:events';
import { Readable, Writable } from 'node:stream';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createImsgFixtureServer, type ImsgFixtureOptions, type ImsgFixtureServer } from './fixture-core.mjs';
import type { SpawnFn } from './imsg-client';

export { DEFAULT_ATTACHMENTS_ROOT } from './fixture-core.mjs';
export type { ImsgFixtureOptions } from './fixture-core.mjs';

export interface ImessageFixture {
  spawnFn: SpawnFn;
  /** argv of every spawn, e.g. ['rpc', '--db', path]. */
  spawns: string[][];
  server: ImsgFixtureServer;
}

export function createImessageFixture(options: ImsgFixtureOptions = {}): ImessageFixture {
  const server = createImsgFixtureServer(options);
  const spawns: string[][] = [];
  const spawnFn: SpawnFn = (_binary, args) => {
    spawns.push([...args]);
    const stdout = new Readable({ read() {} });
    const stderr = new Readable({ read() {} });
    const child = new EventEmitter() as EventEmitter &
      Partial<ChildProcessWithoutNullStreams> & { exitCode: number | null };
    child.exitCode = null;
    const exit = (code: number | null): void => {
      if (child.exitCode !== null) return;
      child.exitCode = code ?? 0;
      stdout.push(null);
      process.nextTick(() => child.emit('exit', code));
    };
    let buffer = '';
    let queue = Promise.resolve();
    const stdin = new Writable({
      write(chunk: Buffer, _encoding, callback) {
        buffer += chunk.toString('utf8');
        for (let i = buffer.indexOf('\n'); i !== -1; i = buffer.indexOf('\n')) {
          const line = buffer.slice(0, i);
          buffer = buffer.slice(i + 1);
          queue = queue.then(async () => {
            if (child.exitCode !== null) return;
            const reply = await server.handle(line);
            for (const out of reply.lines) stdout.push(out + '\n');
            if (reply.exit !== undefined) exit(reply.exit);
          });
        }
        callback();
      },
    });
    Object.assign(child, {
      stdin,
      stdout,
      stderr,
      kill: () => {
        exit(0);
        return true;
      },
    });
    return child as unknown as ChildProcessWithoutNullStreams;
  };
  return { spawnFn, spawns, server };
}
