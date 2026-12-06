/**
 * The in-process WhatsApp fake: a WacliSpawnFn that runs the shared fixture
 * (fixture-core.mjs) without spawning a process, so unit tests exercise the
 * real client, reader, connector and driver against the same corpus as the
 * stub. Test and dev-fixture use only (guarded by no-fixture.test.ts).
 */
import Database from 'better-sqlite3';
import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { runWacliFixture } from './fixture-core.mjs';
import type { WacliSpawnFn } from './wacli-client';

export interface FakeWacli {
  spawnFn: WacliSpawnFn;
  calls: string[][];
}

/** `env` overrides the fixture knobs (WACLI_STUB_SCENARIO, WACLI_STUB_NOW, …) for every call. */
export function fakeWacli(env: NodeJS.ProcessEnv = {}): FakeWacli {
  const calls: string[][] = [];
  const spawnFn: WacliSpawnFn = (_file, args, options: SpawnOptions) => {
    calls.push([...args]);
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdout = new PassThrough(),
      stderr = new PassThrough();
    const abort = new AbortController();
    Object.assign(child, {
      stdout,
      stderr,
      kill: () => {
        abort.abort();
        return true;
      },
    });
    void runWacliFixture(args, { ...(options.env ?? {}), ...env }, { stdout, stderr }, Database, abort.signal).then(
      (code) => {
        stdout.end();
        stderr.end();
        setImmediate(() => child.emit('close', abort.signal.aborted ? null : code));
      },
    );
    return child;
  };
  return { spawnFn, calls };
}
