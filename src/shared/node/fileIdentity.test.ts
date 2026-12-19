import { execFileSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, symlink, rename, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openContainedFile, nativeIdSupportsNodeInode } from './fileIdentity';
const roots: string[] = [];
async function fixture() {
  // Resolved: macOS's default TMPDIR lies under /var, a symlink, and containment refuses symlinked ancestors.
  const root = await mkdtemp(join(await realpath(tmpdir()), 'brief-contained-'));
  roots.push(root);
  await mkdir(join(root, 'account'));
  await writeFile(join(root, 'account', 'original.txt'), 'original');
  return root;
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
it.skipIf(process.platform !== 'win32')('verifies a file beyond the legacy Windows path limit', async () => {
  const root = await fixture();
  const directory = 'a'.repeat(180);
  const filename = `${'b'.repeat(70)}.txt`;
  const relativePath = `account/${directory}/${filename}`;
  const absolutePath = join(root, relativePath);
  expect(absolutePath.length).toBeGreaterThan(260);
  await mkdir(join(root, 'account', directory));
  await writeFile(absolutePath, 'verified attachment');
  const { file } = await openContainedFile({ root, relativePath });
  try {
    expect(await file.readFile('utf8')).toBe('verified attachment');
  } finally {
    await file.close();
  }
});

it('holds exact platform-tagged identity and opened bytes independently of later path replacement', async () => {
  const root = await fixture();
  const verified = await openContainedFile({ root, relativePath: 'account/original.txt' });
  try {
    expect(verified.identity.platform).toBe(process.platform);
    expect(typeof verified.identity.volume).toBe('string');
    expect(typeof verified.identity.file).toBe('string');
    expect(verified.identity.size).toBe(8);
    expect(await verified.file.readFile('utf8')).toBe('original');
    await writeFile(join(root, 'replacement.txt'), 'replaced');
    await rename(join(root, 'account', 'original.txt'), join(root, 'account', 'held-old.txt'));
    await rename(join(root, 'replacement.txt'), join(root, 'account', 'original.txt'));
    expect(await readFile(join(root, 'account', 'original.txt'), 'utf8')).toBe('replaced');
    const bytes = Buffer.alloc(8);
    await verified.file.read(bytes, 0, 8, 0);
    expect(bytes.toString()).toBe('original');
    await expect(
      openContainedFile({ root, relativePath: 'account/original.txt', expectedIdentity: verified.identity }),
    ).rejects.toMatchObject({ code: 'file-unverified' });
  } finally {
    await verified.file.close();
  }
});
it('uses exact bigint file IDs and does not round native identity through Number', async () => {
  const root = await fixture(),
    verified = await openContainedFile({ root, relativePath: 'account/original.txt' });
  try {
    const stats = await lstat(join(root, 'account', 'original.txt'), { bigint: true });
    expect(verified.identity.nodeInode).toBe(String(stats.ino));
    expect(verified.identity.nodeDevice).toBe(String(stats.dev));
    const again = await openContainedFile({
      root,
      relativePath: 'account/original.txt',
      expectedIdentity: verified.identity,
    });
    await again.file.close();
    await expect(
      openContainedFile({
        root,
        relativePath: 'account/original.txt',
        expectedIdentity: { ...verified.identity, file: verified.identity.file + '1' },
      }),
    ).rejects.toMatchObject({ code: 'file-unverified' });
  } finally {
    await verified.file.close();
  }
});
it.each([
  '../outside',
  'account/../original.txt',
  'account/./original.txt',
  '/account/original.txt',
  'account//original.txt',
  'account\\original.txt',
  'account/original.txt:private',
  'C:relative',
  '\\\\server\\share',
  '\\\\?\\C:\\device',
])('refuses non-plain contained path %s before opening it', async (relativePath) => {
  const root = await fixture();
  await expect(openContainedFile({ root, relativePath })).rejects.toMatchObject({ code: 'file-unverified' });
});
it('refuses a real directory junction or symlink leading outside the owned root', async () => {
  const root = await fixture(),
    outside = await fixture();
  await symlink(join(outside, 'account'), join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
  await expect(openContainedFile({ root, relativePath: 'redirect/original.txt' })).rejects.toMatchObject({
    code: 'file-unverified',
  });
});
it.skipIf(process.platform !== 'win32')(
  'rejects an actual NTFS alternate data stream without changing original bytes',
  async () => {
    const root = await fixture(),
      file = join(root, 'account', 'original.txt');
    await writeFile(file + ':hidden', 'private stream');
    await expect(openContainedFile({ root, relativePath: 'account/original.txt:hidden' })).rejects.toMatchObject({
      code: 'file-unverified',
    });
    expect(await readFile(file, 'utf8')).toBe('original');
  },
);

it.skipIf(process.platform !== 'win32')(
  'refuses actual denied Windows read access and preserves original bytes',
  async () => {
    const root = await fixture(),
      file = join(root, 'account', 'original.txt');
    const system = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32');
    const user = execFileSync(join(system, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    const sid = /"(S-\d(?:-\d+)+)"\s*$/m.exec(user)?.[1];
    if (!sid) throw Error('Windows test user SID unavailable');
    try {
      execFileSync(join(system, 'icacls.exe'), [file, '/deny', '*' + sid + ':(R)', '/q'], { windowsHide: true });
      await expect(openContainedFile({ root, relativePath: 'account/original.txt' })).rejects.toMatchObject({
        code: 'file-unverified',
      });
    } finally {
      execFileSync(join(system, 'icacls.exe'), [file, '/remove:d', '*' + sid, '/q'], { windowsHide: true });
    }
    expect(await readFile(file, 'utf8')).toBe('original');
  },
);
it
  .skipIf(process.platform !== 'win32')
  .each(['C:relative', '\\\\server\\share', '\\\\?\\C:\\Windows', '\\\\.\\NUL', 'C:\\owned:stream'])(
  'refuses an ambiguous Windows root %s before file access',
  async (root) => {
    await expect(openContainedFile({ root, relativePath: 'account/original.txt' })).rejects.toMatchObject({
      code: 'file-unverified',
    });
  },
);

it('refuses to project extended or mismatched native IDs into a uint64 lease', () => {
  expect(nativeIdSupportsNodeInode('01000000000000000000000000000000', 1n)).toBe(true);
  expect(nativeIdSupportsNodeInode('01000000000000000100000000000000', 1n)).toBe(false);
  expect(nativeIdSupportsNodeInode('02000000000000000000000000000000', 1n)).toBe(false);
});
