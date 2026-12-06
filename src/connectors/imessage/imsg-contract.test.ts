/**
 * Checks the installed helper's own version and help text. Reads no chat.db:
 * `--version` and `--help` never open the Messages store, and HOME points at
 * an empty temp directory to prove it.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('pinned imsg contract', () => {
  it.runIf(process.platform === 'darwin')('is the locked version and documents the flags the source path uses', () => {
    const home = mkdtempSync(join(tmpdir(), 'brief-imsg-help-'));
    try {
      const run = (...args: string[]): string =>
        execFileSync(resolve('resources/imsg/imsg'), args, {
          env: { PATH: process.env.PATH, HOME: home },
          encoding: 'utf8',
        });
      const lock = JSON.parse(readFileSync('imsg.lock.json', 'utf8')) as { version: string };
      expect(`v${run('--version').trim()}`).toBe(lock.version);
      expect(run('rpc', '--help')).toContain('--db <value>');
      const history = run('history', '--help');
      // start is inclusive and end exclusive; the connector's [lo, hi) paging relies on both.
      expect(history).toMatch(/--start <value>\s+ISO8601 start \(inclusive\)/);
      expect(history).toMatch(/--end <value>\s+ISO8601 end \(exclusive\)/);
      for (const flag of ['--chat-id', '--limit', '--attachments']) expect(history).toContain(flag);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
