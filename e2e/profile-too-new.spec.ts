/**
 * A profile written by a newer Brief is refused before anything starts
 * (profile-compatibility, "A newer profile is refused without changes").
 *
 * Launches the real app on a profile stamped with a schema version this build
 * does not know. Main must show its error dialog (which blocks, so the process
 * stays up) without forking either utility process, and the database and its
 * WAL frames must be byte-identical afterwards. The process is then killed.
 */
import { expect, test } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNewerProfile } from './helpers/profileBuilders';

const electronBinary = createRequire(import.meta.url)('electron') as unknown as string;

function durable(dir: string): Record<string, string> {
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.startsWith('brief.db') && !f.endsWith('-shm'))
      .map((f) => [f, readFileSync(join(dir, f))] as const)
      .filter(([f, bytes]) => !(f.endsWith('-wal') && bytes.length === 0))
      .map(([f, bytes]): [string, string] => [f, bytes.toString('base64')])
      .sort((a, b) => a[0].localeCompare(b[0])),
  );
}

function descendants(pid: number): string[] {
  let out = '';
  try {
    out = execFileSync('ps', ['-Ao', 'pid=,ppid=,command='], { encoding: 'utf8' });
  } catch {
    return [];
  }
  const rows = out
    .split('\n')
    .map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter((m): m is RegExpMatchArray => !!m);
  const found: string[] = [];
  const queue = [pid];
  while (queue.length) {
    const parent = queue.shift()!;
    for (const [, child, ppid, command] of rows)
      if (Number(ppid) === parent) {
        found.push(command!);
        queue.push(Number(child));
      }
  }
  return found;
}

test('a newer profile is refused: no worker forks and no data changes', async () => {
  test.setTimeout(60_000);
  const dir = mkdtempSync(join(tmpdir(), 'brief-e2e-newer-profile-'));
  try {
    createNewerProfile(dir);
    const before = durable(dir);

    const child = spawn(electronBinary, ['.', `--user-data-dir=${dir}`], {
      cwd: process.cwd(),
      env: { ...process.env },
      stdio: 'ignore',
    });
    let exited = false;
    child.on('exit', () => {
      exited = true;
    });
    try {
      // Long enough for bootstrap to have forked workers if it were going to.
      await new Promise((resolve) => setTimeout(resolve, 8000));
      const commands = descendants(child.pid!);
      expect(commands.filter((c) => /node\.mojom\.NodeService|retrieval-worker|backfill-worker/.test(c))).toEqual([]);
      // Either still showing the modal error, or already gone after it: never running normally.
      if (!exited) expect(commands.some((c) => /--type=renderer/.test(c))).toBe(false);
    } finally {
      if (!exited) child.kill('SIGKILL');
      await new Promise((resolve) => (exited ? resolve(null) : child.once('exit', resolve)));
    }
    expect(durable(dir)).toEqual(before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
