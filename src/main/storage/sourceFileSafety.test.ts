import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm, symlink, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openSourceFile, hashSourceFile } from './sourceFileSafety';
let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'brief-media-safety-'));
  await mkdir(join(root, 'account'));
  await writeFile(join(root, 'account/photo'), 'test');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
it.skipIf(process.platform !== 'win32')(
  'honors cancellation while the verified Windows descriptor is opening',
  async () => {
    const controller = new AbortController();
    const reason = new Error('owned-hash-cancelled');
    const pending = hashSourceFile(join(root, 'account/photo'), controller.signal);
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  },
);
it('refuses traversal, foreign-account paths, invalid account identities and symlink ancestors', async () => {
  for (const [account, path] of [
    ['account', '../photo'],
    ['account', 'account/../photo'],
    ['account', 'other/photo'],
    ['../account', 'account/photo'],
    ['account', 'account\\photo'],
  ])
    await expect(openSourceFile(root, account!, path!, { size: 4 })).rejects.toThrow();
  await rename(join(root, 'account'), join(root, 'old'));
  await symlink(join(root, 'old'), join(root, 'account'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(openSourceFile(root, 'account', 'account/photo', { size: 4 })).rejects.toThrow();
});
it('checks reserved identity and holds the verified descriptor through path replacement', async () => {
  const opened = await openSourceFile(root, 'account', 'account/photo', { size: 4 });
  try {
    await expect(
      openSourceFile(root, 'account', 'account/photo', {
        size: 4,
        inode:
          typeof opened.identity.inode === 'number'
            ? opened.identity.inode + 1
            : (('win32:' + (BigInt(opened.identity.inode.slice(6)) + 1n)) as `win32:${string}`),
      }),
    ).rejects.toThrow('media-file-changed');
    await expect(openSourceFile(root, 'account', 'account/photo', { size: 5 })).rejects.toThrow('media-file-changed');
    await rename(join(root, 'account/photo'), join(root, 'account/old'));
    await writeFile(join(root, 'account/photo'), 'evil');
    expect((await opened.file.readFile()).toString()).toBe('test');
    await expect(openSourceFile(root, 'account', 'account/photo', opened.identity)).rejects.toThrow(
      'media-file-changed',
    );
  } finally {
    await opened.file.close();
  }
});

it('preserves missing-file classification for source recovery', async () => {
  await expect(openSourceFile(root, 'account', 'account/absent', { size: 4 })).rejects.toMatchObject({
    code: 'ENOENT',
  });
});
