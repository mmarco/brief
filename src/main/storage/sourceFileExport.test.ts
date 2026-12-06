import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, realpath, writeFile, readFile, rm, readdir, symlink, link, unlink, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { exportSourceFile } from './sourceFileExport';
import { openSelectedSourceFile } from './sourceFileSafety';
import type { ResolvedSourceFile } from './sourceFileResolution';
let owned: string, file: ResolvedSourceFile, current: boolean;
beforeEach(async () => {
  owned = await realpath(await mkdtemp(join(tmpdir(), 'brief-export-owned-')));
  current = true;
  const path = join(owned, 'verified.txt'),
    bytes = Buffer.from('Original verified bytes\n');
  await writeFile(path, bytes);
  const checked = await openSelectedSourceFile(path);
  await checked.file.close();
  file = {
    id: 'a'.repeat(64),
    source: 'imessage',
    accountId: 'account',
    path,
    filename: 'verified.txt',
    bytes: bytes.length,
    digest: createHash('sha256').update(bytes).digest('hex'),
    identity: checked.identity,
    current: () => current,
    open: async () => {
      if (!current) throw new Error('file-stale');
      return (await openSelectedSourceFile(path, checked.identity)).file;
    },
  };
});
afterEach(async () => {
  await rm(owned, { recursive: true, force: true });
});
it('publishes exact verified bytes and leaves the source intact; cancellation writes nothing', async () => {
  const destination = join(owned, 'copy.txt'),
    before = await readFile(file.path);
  expect(await exportSourceFile(file, async () => null)).toBe(false);
  expect(await readdir(owned)).toEqual(['verified.txt']);
  expect(
    await exportSourceFile(file, async (name) => {
      expect(name).toBe('verified.txt');
      return { path: destination, overwriteConfirmed: false };
    }),
  ).toBe(true);
  expect(await readFile(destination)).toEqual(before);
  expect(await readFile(file.path)).toEqual(before);
  expect((await readdir(owned)).filter((n) => n.startsWith('.brief-export-'))).toEqual([]);
});
it('requires native overwrite confirmation and refuses a destination changed during the copy', async () => {
  const path = join(owned, 'copy.txt');
  await writeFile(path, 'Previous');
  await expect(exportSourceFile(file, async () => ({ path, overwriteConfirmed: false }))).rejects.toThrow(
    'export-overwrite-unconfirmed',
  );
  expect(await readFile(path, 'utf8')).toBe('Previous');
  await expect(
    exportSourceFile(file, async () => ({ path, overwriteConfirmed: true }), {
      beforePublication: async () => {
        await writeFile(path, 'Changed while dialog/copy ran');
      },
    }),
  ).rejects.toThrow('export-destination-changed');
  expect(await readFile(path, 'utf8')).toBe('Changed while dialog/copy ran');
  expect(await exportSourceFile(file, async () => ({ path, overwriteConfirmed: true }))).toBe(true);
  expect(await readFile(path)).toEqual(await readFile(file.path));
  expect((await readdir(owned)).filter((n) => n.startsWith('.brief-export-'))).toEqual([]);
});
it('refuses symbolic destinations, source aliases, changed sources and deletion before publication without partial files', async () => {
  const path = join(owned, 'copy.txt');
  if (process.platform === 'win32') await symlink(dirname(file.path), path, 'junction');
  else await symlink(file.path, path);
  await expect(exportSourceFile(file, async () => ({ path, overwriteConfirmed: true }))).rejects.toThrow(
    'export-destination-unsafe',
  );
  if (process.platform === 'win32') await rmdir(path);
  else await unlink(path);
  await link(file.path, path);
  await expect(exportSourceFile(file, async () => ({ path, overwriteConfirmed: true }))).rejects.toThrow(
    'export-source-destination',
  );
  await unlink(path);
  await expect(
    exportSourceFile(file, async () => ({ path, overwriteConfirmed: false }), {
      beforePublication: async () => {
        current = false;
      },
    }),
  ).rejects.toThrow('file-stale');
  await expect(readFile(path)).rejects.toThrow();
  current = true;
  await expect(
    exportSourceFile(file, async () => ({ path, overwriteConfirmed: false }), {
      beforePublication: async () => {
        await writeFile(file.path, 'Changed bytes');
      },
    }),
  ).rejects.toThrow('media-file-changed');
  expect((await readdir(owned)).filter((n) => n.startsWith('.brief-export-'))).toEqual([]);
  await expect(readFile(path)).rejects.toThrow();
});
it('does not publish when bytes no longer match stored verification or the destination directory is unavailable', async () => {
  const path = join(owned, 'copy.txt');
  file.digest = 'b'.repeat(64);
  await expect(exportSourceFile(file, async () => ({ path, overwriteConfirmed: false }))).rejects.toThrow(
    'export-source-changed',
  );
  await expect(readFile(path)).rejects.toThrow();
  await expect(
    exportSourceFile(file, async () => ({ path: join(owned, 'absent', 'copy'), overwriteConfirmed: false })),
  ).rejects.toThrow();
  expect(await readFile(file.path, 'utf8')).toBe('Original verified bytes\n');
  expect((await readdir(owned)).filter((n) => n.startsWith('.brief-export-'))).toEqual([]);
});
