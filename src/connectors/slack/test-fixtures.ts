/**
 * The in-process Slack fake: a SlacrawlSpawnFn that runs the shared fixture
 * (fixture-core.mjs) without spawning a process, so unit tests exercise the
 * real client, reader, connector and driver against the same corpus as the
 * stub. Test and dev-fixture use only.
 */
import Database from 'better-sqlite3';
import { EventEmitter } from 'node:events';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { runSlacrawlFixture } from './fixture-core.mjs';
import type { SlacrawlSpawnFn } from './slacrawl-client';

export interface FakeSlacrawl {
  spawnFn: SlacrawlSpawnFn;
  calls: string[][];
}

/** `env` overrides the fixture knobs (SLACRAWL_STUB_SCENARIO, SLACRAWL_STUB_NOW, …) for every call. */
export function fakeSlacrawl(env: NodeJS.ProcessEnv = {}): FakeSlacrawl {
  const calls: string[][] = [];
  const spawnFn: SlacrawlSpawnFn = (_file, args, options: SpawnOptions) => {
    calls.push([...args]);
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdout = new PassThrough(),
      stderr = new PassThrough(),
      stdin = new PassThrough();
    const abort = new AbortController();
    Object.assign(child, {
      stdout,
      stderr,
      stdin,
      kill: () => {
        abort.abort();
        return true;
      },
    });
    void runSlacrawlFixture(
      args,
      { ...(options.env ?? {}), ...env },
      { stdout, stderr, stdin },
      Database,
      abort.signal,
    ).then((code) => {
      stdout.end();
      stderr.end();
      setImmediate(() => child.emit('close', abort.signal.aborted ? null : code));
    });
    return child;
  };
  return { spawnFn, calls };
}

/** The fixture session: any token starting `xoxc-fixture` signs in. */
export const FIXTURE_SESSION = { token: 'xoxc-fixture-token', cookie: 'xoxd-fixture-cookie' } as const;
