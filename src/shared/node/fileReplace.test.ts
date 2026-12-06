import { nativeFileLockExecutable } from '../../../tests/fixtures/native-file-lock';
import { expect, it } from 'vitest';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { startOwnedProcess } from './ownedProcess';
import { replaceOwnedFile } from './fileReplace';
type Held = ReturnType<typeof startOwnedProcess>;
async function bounded<T>(promise: Promise<T>, phase: string, wait = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(phase)), wait);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
function release(held: Held): void {
  if (held.child.stdin && !held.child.stdin.writableEnded) held.child.stdin.end('\n');
}
async function hold(exe: string, file: string): Promise<Held> {
  const held = startOwnedProcess({ file: exe, args: [file] });
  try {
    await bounded(
      new Promise<void>((done, fail) => {
        held.child.stdout!.once('data', (bytes) =>
          String(bytes).trim() === 'locked' ? done() : fail(Error('wrong lock readiness')),
        );
        held.child.once('error', fail);
        held.child.once('exit', () => fail(Error('lock exited before readiness')));
      }),
      'lock readiness timeout',
      30000,
    );
    return held;
  } catch (error) {
    await bounded(held.terminate(), 'lock startup cleanup timeout');
    throw error;
  }
}
it.skipIf(process.platform !== 'win32')(
  'Windows sharing retries preserve both copies on refusal and publish atomically after release',
  async () => {
    const root = await mkdtemp(join(tmpdir(), 'brief-replace-owned-'));
    let held: Held | undefined;
    try {
      const source = join(root, 'next.tmp'),
        destination = join(root, 'current.json');
      await writeFile(source, 'new verified bytes');
      await writeFile(destination, 'last verified bytes');
      const exe = nativeFileLockExecutable();
      held = await hold(exe, destination);
      await expect(replaceOwnedFile(source, destination, { attempts: 2, delayMs: 10 })).rejects.toMatchObject({
        code: expect.stringMatching(/EPERM|EACCES|EBUSY/),
      });
      expect(await readFile(source, 'utf8')).toBe('new verified bytes');
      release(held);
      expect(await bounded(held.result, 'first lock settlement timeout')).toMatchObject({ code: 0 });
      expect(await readFile(destination, 'utf8')).toBe('last verified bytes');
      held = await hold(exe, destination);
      const active = held,
        replacement = replaceOwnedFile(source, destination, { attempts: 10, delayMs: 20 });
      const releaseTimer = setTimeout(() => release(active), 60);
      try {
        await replacement;
      } finally {
        clearTimeout(releaseTimer);
        release(active);
      }
      expect(await bounded(held.result, 'second lock settlement timeout')).toMatchObject({ code: 0 });
      expect(await readFile(destination, 'utf8')).toBe('new verified bytes');
      await expect(readFile(source)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (held) await bounded(held.terminate(), 'lock final cleanup timeout');
      await rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  },
  90000,
);
