import { afterEach, expect, it, vi } from 'vitest';
import { startOwnedProcess } from '../src/shared/node/ownedProcess';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { installWindowsHelper, validateArchiveNames } = require('../scripts/windows/helper-install.cjs') as {
  installWindowsHelper: (options: {
    root: string;
    name: string;
    lock: Record<string, unknown>;
    cacheRoot: string;
    downloadFile?: (url: string, file: string) => Promise<void>;
  }) => Promise<{ target: string; executable: string }>;
  validateArchiveNames: (names: string[]) => string[];
};
const { nativeHelperFixture } = require('./fixtures/windows-helper-artifact.cjs');
const native = process.platform === 'win32' && process.arch === 'arm64';

const directories: string[] = [];
const temp = () => {
  const path = mkdtempSync(join(tmpdir(), 'brief-helper-promotion-'));
  directories.push(path);
  return path;
};
afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});
it('rejects archive traversal, Windows aliases and duplicate target paths before extraction', () => {
  for (const names of [
    ['../escape'],
    ['/absolute'],
    ['C:/device'],
    ['safe:stream'],
    ['dir/../escape'],
    ['one.exe', 'ONE.exe'],
    ['dir\\escape'],
    ['.installed.json'],
  ]) {
    expect(() => validateArchiveNames(names), names.join(',')).toThrow();
  }
  expect(validateArchiveNames(['LICENSE.txt', 'bin/', 'bin/helper.exe'])).toEqual([
    'LICENSE.txt',
    'bin',
    'bin/helper.exe',
  ]);
});
it.runIf(native)(
  'installs the actual ARM64 helper into independent worktree resources through one immutable cache',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      cacheRoot = temp(),
      a = temp(),
      b = join(temp(), 'tree a & (Ω)');
    const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
    delete entry.cacheRelativeArchivePath;
    const lock = { ...fixture.lock, artifacts: { 'win32-arm64': entry } };
    const downloadFile = async (_url: string, file: string) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      copyFileSync(fixture.archive, file);
    };
    const result = await Promise.all(
      [a, b].map((root) => installWindowsHelper({ root, name: 'wacli', lock, cacheRoot, downloadFile })),
    );
    for (const installed of result) {
      expect(installed.target).toBe('win32-arm64');
      expect(existsSync(installed.executable)).toBe(true);
    }
    expect(statSync(result[0]!.executable, { bigint: true }).ino).not.toBe(
      statSync(result[1]!.executable, { bigint: true }).ino,
    );
    for (const root of [a, b]) {
      const manifest = JSON.parse(readFileSync(join(root, 'resources/wacli/.installed.json'), 'utf8'));
      expect(manifest).toMatchObject({
        target: 'win32-arm64',
        version: lock.version,
        executableSha256: fixture.artifact.executableSha256,
      });
    }
  },
  30000,
);
it.runIf(native)(
  'retains the last verified resource when a changed lock download is corrupt',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
    delete entry.cacheRelativeArchivePath;
    const lock = { ...fixture.lock, artifacts: { 'win32-arm64': entry } };
    const installed = await installWindowsHelper({
      root,
      name: 'wacli',
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const before = digest(installed.executable),
      manifest = readFileSync(join(root, 'resources/wacli/.installed.json'), 'utf8');
    const changed = {
      ...lock,
      version: lock.version + '-next',
      artifacts: { 'win32-arm64': { ...entry, sha256: 'a'.repeat(64), archiveSha256: 'a'.repeat(64) } },
    };
    await expect(
      installWindowsHelper({
        root,
        name: 'wacli',
        lock: changed,
        cacheRoot,
        downloadFile: async (_url, file) => writeFileSync(file, 'corrupt'),
      }),
    ).rejects.toThrow('helper-archive-hash');
    expect(digest(installed.executable)).toBe(before);
    expect(readFileSync(join(root, 'resources/wacli/.installed.json'), 'utf8')).toBe(manifest);
  },
  30000,
);
it.runIf(native)(
  'reports a private unpublished artifact missing from the machine cache without touching existing files',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    mkdirSync(join(root, 'resources/wacli'), { recursive: true });
    writeFileSync(join(root, 'resources/wacli/held.txt'), 'held');
    await expect(installWindowsHelper({ root, name: 'wacli', lock: fixture.lock, cacheRoot })).rejects.toThrow(
      'helper-private-release-unavailable',
    );
    expect(readFileSync(join(root, 'resources/wacli/held.txt'), 'utf8')).toBe('held');
  },
);

it.runIf(native)(
  'restores the previous artifact after interrupted promotion and resumes from its journal',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
    delete entry.cacheRelativeArchivePath;
    const lock = { ...fixture.lock, artifacts: { 'win32-arm64': entry } };
    const options = {
      root,
      name: 'wacli',
      lock,
      cacheRoot,
      downloadFile: async (_url: string, file: string) => copyFileSync(fixture.archive, file),
    };
    const held = await installWindowsHelper(options);
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const before = digest(held.executable),
      nodeFs = require('node:fs'),
      rename = nodeFs.renameSync;
    let interrupted = false;
    vi.spyOn(nodeFs, 'renameSync').mockImplementation((from: unknown, to: unknown) => {
      if (!interrupted && String(from).endsWith('payload') && String(to) === join(root, 'resources/wacli')) {
        interrupted = true;
        throw Object.assign(new Error('promotion interrupted'), { code: 'EIO' });
      }
      return rename(from, to);
    });
    await expect(
      installWindowsHelper({ ...options, lock: { ...lock, version: lock.version + '-next' } }),
    ).rejects.toThrow('promotion interrupted');
    expect(interrupted).toBe(true);
    expect(digest(held.executable)).toBe(before);
    expect(existsSync(join(root, 'resources/.wacli-journal.json'))).toBe(true);
    vi.restoreAllMocks();
    expect((await installWindowsHelper(options)).target).toBe('win32-arm64');
    expect(digest(held.executable)).toBe(before);
    expect(existsSync(join(root, 'resources/.wacli-journal.json'))).toBe(false);
  },
  30000,
);

it.runIf(native)(
  'recovers a real process termination after moving the previous verified install',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
    delete entry.cacheRelativeArchivePath;
    const lock = { ...fixture.lock, artifacts: { 'win32-arm64': entry } };
    const held = await installWindowsHelper({
      root,
      name: 'wacli',
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex'),
      before = digest(held.executable);
    const marker = join(root, 'interruption-marker');
    const owner = startOwnedProcess({
      file: process.execPath,
      args: [resolve('tests/fixtures/windows-helper-install-child.cjs'), root, cacheRoot, 'interrupt', marker],
    });
    owner.child.stdin!.end();
    let output = '';
    owner.child.stderr!.on('data', (bytes) => {
      output += String(bytes);
    });
    try {
      const deadline = Date.now() + 15000;
      while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
      expect(existsSync(marker), output).toBe(true);
      expect(existsSync(held.executable)).toBe(false);
    } finally {
      await owner.terminate();
    }
    const restored = await installWindowsHelper({ root, name: 'wacli', lock, cacheRoot });
    expect(digest(restored.executable)).toBe(before);
    expect(existsSync(join(root, 'resources/.wacli-journal.json'))).toBe(false);
    expect(existsSync(join(root, 'resources/.wacli-lock.json'))).toBe(false);
  },
  30000,
);

it.runIf(native)(
  'installs concurrently from two native setup processes with an immutable shared cache',
  async () => {
    const cacheRoot = temp(),
      roots = [temp(), join(temp(), 'independent Ω & (two)')];
    const jobs = roots.map((root) =>
      startOwnedProcess({
        file: process.execPath,
        args: [resolve('tests/fixtures/windows-helper-install-child.cjs'), root, cacheRoot, 'install'],
      }),
    );
    const errors = jobs.map(() => '');
    for (const [index, owner] of jobs.entries()) {
      owner.child.stdin!.end();
      owner.child.stdout!.resume();
      owner.child.stderr!.on('data', (bytes) => {
        errors[index] += String(bytes);
      });
    }
    try {
      const results = await Promise.all(jobs.map((owner) => owner.result));
      for (const [index, result] of results.entries()) expect(result.code, errors[index]).toBe(0);
    } finally {
      await Promise.all(jobs.map((owner) => owner.terminate()));
    }
    const files = roots.map((root) => join(root, 'resources/wacli/wacli.exe'));
    expect(statSync(files[0]!, { bigint: true }).ino).not.toBe(statSync(files[1]!, { bigint: true }).ino);
  },
  30000,
);
it.runIf(native)(
  'refuses an actual x64 executable even when both replacement hashes match the lock',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
    delete entry.cacheRelativeArchivePath;
    const lock = { ...fixture.lock, artifacts: { 'win32-arm64': entry } };
    const held = await installWindowsHelper({
      root,
      name: 'wacli',
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex'),
      before = digest(held.executable);
    const source = temp(),
      archive = join(temp(), 'wrong-arch.zip');
    copyFileSync(
      join(homedir(), '.local/share/brief-dev/tools/msys2/20260927/usr/bin/make.exe'),
      join(source, 'wacli.exe'),
    );
    execFileSync(join(process.env.SystemRoot!, 'System32/tar.exe'), ['-a', '-cf', archive, 'wacli.exe'], {
      cwd: source,
      windowsHide: true,
    });
    const replacement = {
      ...lock,
      version: lock.version + '-wrong-arch',
      artifacts: {
        'win32-arm64': {
          ...entry,
          archiveSha256: digest(archive),
          executableSha256: digest(join(source, 'wacli.exe')),
        },
      },
    };
    await expect(
      installWindowsHelper({
        root,
        name: 'wacli',
        lock: replacement,
        cacheRoot,
        downloadFile: async (_url, file) => copyFileSync(archive, file),
      }),
    ).rejects.toThrow(/arm64|architecture/);
    expect(digest(held.executable)).toBe(before);
  },
  30000,
);

it.runIf(native).each(['directory', 'file'] as const)(
  'revalidates a shared cache path created by another installer as a %s',
  async (kind) => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    const entry = { ...fixture.artifact, url: 'https://fixture.invalid/native.zip' };
    delete entry.cacheRelativeArchivePath;
    const lock = { ...fixture.lock, artifacts: { 'win32-arm64': entry } };
    const collision = join(cacheRoot, 'cache', 'helpers', 'wacli');
    const hostFs = require('node:fs') as typeof import('node:fs');
    const createDirectory = hostFs.mkdirSync as typeof mkdirSync;
    let raced = false;
    // Real filesystem interleaving: another installer publishes this path after
    // existsSync, immediately before this installer's mkdirSync. The repeated
    // native mkdir raises EEXIST; all extraction/hash/native validation is real.
    vi.spyOn(hostFs, 'mkdirSync').mockImplementation((...args: Parameters<typeof mkdirSync>) => {
      if (!raced && String(args[0]) === collision) {
        raced = true;
        if (kind === 'directory') createDirectory(collision);
        else writeFileSync(collision, 'held file bytes');
      }
      return createDirectory(...args);
    });
    const installing = installWindowsHelper({
      root,
      name: 'wacli',
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    if (kind === 'file') {
      await expect(installing).rejects.toThrow('helper-linked-directory');
      expect(readFileSync(collision, 'utf8')).toBe('held file bytes');
    } else {
      const result = await installing;
      expect(existsSync(result.executable)).toBe(true);
      expect(JSON.parse(readFileSync(join(root, 'resources/wacli/.installed.json'), 'utf8')).target).toBe(
        'win32-arm64',
      );
    }
    expect(raced).toBe(true);
  },
  30000,
);
