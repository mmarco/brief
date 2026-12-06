import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';

const require = createRequire(import.meta.url);
const { runPosixPreparation } = require('../scripts/dev-posix-preparation.cjs');

describe('POSIX preparation process group', () => {
  it('escalates termination for a build child that ignores SIGTERM', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 4343 });
    let alive = true;
    const signals: Array<string | number> = [];
    const result = runPosixPreparation(
      { file: '/node', args: [], cwd: '/checkout', env: {} },
      {},
      {
        spawn: () => child,
        kill: (pid: number, signal: string | number) => {
          expect(pid).toBe(-4343);
          if (!alive) throw Object.assign(Error('gone'), { code: 'ESRCH' });
          signals.push(signal);
          if (signal === 'SIGKILL') alive = false;
        },
        sleep: async () => {},
      },
    );
    child.emit('close', 23, null);
    expect(await result).toBe(23);
    expect(signals).toContain('SIGKILL');
  });

  it('does not settle cancellation after npm closes while its group still contains a build child', async () => {
    const child = Object.assign(new EventEmitter(), { pid: 4242 });
    const controller = new AbortController();
    let groupAlive = true;
    let release!: () => void;
    const descendant = new Promise<void>((resolve) => {
      release = resolve;
    });
    const signals: Array<string | number> = [];
    let settled = false;
    const result = runPosixPreparation(
      { file: '/node', args: ['/npm-cli.js', 'ci'], cwd: '/checkout', env: {} },
      { signal: controller.signal },
      {
        spawn: (_file: string, _args: string[], options: { detached: boolean; shell: boolean }) => {
          expect(options.detached).toBe(true);
          expect(options.shell).toBe(false);
          return child;
        },
        kill: (pid: number, signal: string | number) => {
          expect(pid).toBe(-4242);
          if (!groupAlive) throw Object.assign(Error('gone'), { code: 'ESRCH' });
          signals.push(signal);
        },
        sleep: async () => {
          await descendant;
          groupAlive = false;
        },
      },
    ).then((code: number) => {
      settled = true;
      return code;
    });
    controller.abort();
    child.emit('close', 0, null);
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    expect(await result).toBe(130);
    expect(signals).toContain('SIGTERM');
  });
});
