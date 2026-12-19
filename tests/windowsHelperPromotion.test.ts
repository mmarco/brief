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
const { installWindowsMedia, validateArchiveNames } = require('../scripts/windows/helper-install.cjs') as {
  installWindowsMedia: (options: {
    root: string;
    lock: Record<string, unknown>;
    cacheRoot: string;
    downloadFile?: (url: string, file: string) => Promise<void>;
  }) => Promise<{ target: string; executable: string }>;
  validateArchiveNames: (names: string[]) => string[];
};
const { nativeHelperFixture } = require('./fixtures/windows-helper-artifact.cjs');
const native = process.platform === 'win32' && process.arch === 'arm64';
// The reader-media helper (its own lock and cached archive) exercises the promotion owner: no source helper has a
// Windows installer since add-browser-session-sources group 17. Its install target is the resource folder.
const FFMPEG = 'ffmpeg/arm64/ffmpeg.exe';
const ffmpeg = (installed: { executable: string }): string => join(installed.executable, FFMPEG);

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
      [a, b].map((root) => installWindowsMedia({ root, lock, cacheRoot, downloadFile })),
    );
    for (const installed of result) {
      expect(installed.target).toBe('win32-arm64');
      expect(existsSync(ffmpeg(installed))).toBe(true);
    }
    expect(statSync(ffmpeg(result[0]!), { bigint: true }).ino).not.toBe(
      statSync(ffmpeg(result[1]!), { bigint: true }).ino,
    );
    for (const root of [a, b]) {
      const manifest = JSON.parse(readFileSync(join(root, 'resources/reader-media/.installed.json'), 'utf8'));
      expect(manifest).toMatchObject({
        target: 'win32-arm64',
        version: lock.version,
        sha256: fixture.artifact.archiveSha256,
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
    const installed = await installWindowsMedia({
      root,
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const before = digest(ffmpeg(installed)),
      manifest = readFileSync(join(root, 'resources/reader-media/.installed.json'), 'utf8');
    const changed = {
      ...lock,
      version: lock.version + '-next',
      artifacts: { 'win32-arm64': { ...entry, sha256: 'a'.repeat(64), archiveSha256: 'a'.repeat(64) } },
    };
    await expect(
      installWindowsMedia({
        root,
        lock: changed,
        cacheRoot,
        downloadFile: async (_url, file) => writeFileSync(file, 'corrupt'),
      }),
    ).rejects.toThrow('helper-archive-hash');
    expect(digest(ffmpeg(installed))).toBe(before);
    expect(readFileSync(join(root, 'resources/reader-media/.installed.json'), 'utf8')).toBe(manifest);
  },
  30000,
);
it.runIf(native)(
  'reports a private unpublished artifact missing from the machine cache without touching existing files',
  async () => {
    const fixture = nativeHelperFixture(resolve('.')),
      root = temp(),
      cacheRoot = temp();
    mkdirSync(join(root, 'resources/reader-media'), { recursive: true });
    writeFileSync(join(root, 'resources/reader-media/held.txt'), 'held');
    await expect(installWindowsMedia({ root, lock: fixture.lock, cacheRoot })).rejects.toThrow(
      'helper-private-release-unavailable',
    );
    expect(readFileSync(join(root, 'resources/reader-media/held.txt'), 'utf8')).toBe('held');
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
      lock,
      cacheRoot,
      downloadFile: async (_url: string, file: string) => copyFileSync(fixture.archive, file),
    };
    const held = await installWindowsMedia(options);
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
    const before = digest(ffmpeg(held)),
      nodeFs = require('node:fs'),
      rename = nodeFs.renameSync;
    let interrupted = false;
    vi.spyOn(nodeFs, 'renameSync').mockImplementation((from: unknown, to: unknown) => {
      if (!interrupted && String(from).endsWith('payload') && String(to) === join(root, 'resources/reader-media')) {
        interrupted = true;
        throw Object.assign(new Error('promotion interrupted'), { code: 'EIO' });
      }
      return rename(from, to);
    });
    await expect(
      installWindowsMedia({ ...options, lock: { ...lock, version: lock.version + '-next' } }),
    ).rejects.toThrow('promotion interrupted');
    expect(interrupted).toBe(true);
    expect(digest(ffmpeg(held))).toBe(before);
    expect(existsSync(join(root, 'resources/.reader-media-journal.json'))).toBe(true);
    vi.restoreAllMocks();
    expect((await installWindowsMedia(options)).target).toBe('win32-arm64');
    expect(digest(ffmpeg(held))).toBe(before);
    expect(existsSync(join(root, 'resources/.reader-media-journal.json'))).toBe(false);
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
    const held = await installWindowsMedia({
      root,
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex'),
      before = digest(ffmpeg(held));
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
      expect(existsSync(ffmpeg(held))).toBe(false);
    } finally {
      await owner.terminate();
    }
    const restored = await installWindowsMedia({ root, lock, cacheRoot });
    expect(digest(ffmpeg(restored))).toBe(before);
    expect(existsSync(join(root, 'resources/.reader-media-journal.json'))).toBe(false);
    expect(existsSync(join(root, 'resources/.reader-media-lock.json'))).toBe(false);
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
    const files = roots.map((root) => join(root, 'resources/reader-media', FFMPEG));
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
    const held = await installWindowsMedia({
      root,
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    const digest = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex'),
      before = digest(ffmpeg(held));
    const source = temp(),
      archive = join(temp(), 'wrong-arch.zip');
    mkdirSync(join(source, 'ffmpeg/arm64'), { recursive: true });
    for (const tool of ['ffmpeg', 'ffprobe'])
      copyFileSync(
        join(homedir(), '.local/share/brief-dev/tools/msys2/20260927/usr/bin/make.exe'),
        join(source, `ffmpeg/arm64/${tool}.exe`),
      );
    execFileSync(join(process.env.SystemRoot!, 'System32/tar.exe'), ['-a', '-cf', archive, 'ffmpeg'], {
      cwd: source,
      windowsHide: true,
    });
    const x64 = digest(join(source, FFMPEG));
    const replacement = {
      ...lock,
      version: lock.version + '-wrong-arch',
      artifacts: {
        'win32-arm64': {
          ...entry,
          archiveSha256: digest(archive),
          outputs: { ffmpeg: x64, ffprobe: x64 },
          payloadFiles: [
            { path: 'ffmpeg/arm64/ffmpeg.exe', sha256: x64 },
            { path: 'ffmpeg/arm64/ffprobe.exe', sha256: x64 },
          ],
        },
      },
    };
    await expect(
      installWindowsMedia({
        root,
        lock: replacement,
        cacheRoot,
        downloadFile: async (_url, file) => copyFileSync(archive, file),
      }),
    ).rejects.toThrow(/arm64|architecture/);
    expect(digest(ffmpeg(held))).toBe(before);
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
    const collision = join(cacheRoot, 'cache', 'helpers', 'reader-media');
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
    const installing = installWindowsMedia({
      root,
      lock,
      cacheRoot,
      downloadFile: async (_url, file) => copyFileSync(fixture.archive, file),
    });
    if (kind === 'file') {
      await expect(installing).rejects.toThrow('helper-linked-directory');
      expect(readFileSync(collision, 'utf8')).toBe('held file bytes');
    } else {
      const result = await installing;
      expect(existsSync(ffmpeg(result))).toBe(true);
      expect(JSON.parse(readFileSync(join(root, 'resources/reader-media/.installed.json'), 'utf8')).target).toBe(
        'win32-arm64',
      );
    }
    expect(raced).toBe(true);
  },
  30000,
);
