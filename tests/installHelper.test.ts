/**
 * scripts/install-helper.cjs step 4: a linked worktree reuses the main
 * checkout's verified helper instead of downloading it, and only when the
 * manifest names exactly the locked version and sha256.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
type Verify = (dir: string, binaryRel: string, teamId: string) => boolean;
// Windows cannot run APFS cp flags. Exercise the same production reuse
// function with an equivalent test-only filesystem copy; Mac keeps real cp.
const entry = fileURLToPath(new URL('../scripts/install-helper.cjs', import.meta.url));
const module = { exports: {} };
if (process.platform === 'win32')
  runInNewContext(
    readFileSync(entry, 'utf8'),
    {
      module,
      __dirname: dirname(entry),
      __filename: entry,
      process,
      console,
      Buffer,
      require: (id: string) =>
        id === 'node:child_process'
          ? {
              ...require(id),
              spawnSync: (program: string, args: string[], options: unknown) => {
                if (program === 'cp') {
                  cpSync(args[1]!, args[2]!, { recursive: true, preserveTimestamps: true });
                  return { status: 0 };
                }
                return require(id).spawnSync(program, args, options);
              },
            }
          : require(id),
    },
    { filename: entry },
  );
const helper = (process.platform === 'win32' ? module.exports : require('../scripts/install-helper.cjs')) as {
  mainCheckoutRoot: (root: string) => string | null;
  reuseFromMainCheckout: (
    name: string,
    lock: object,
    artifact: { url: string; sha256: string },
    from: string | null,
    to: string,
    verify?: Verify,
  ) => boolean;
  verifyHelperSignature: Verify;
};
const { mainCheckoutRoot, verifyHelperSignature } = helper;
// The copy mechanics run against a stand-in signature check; the real one is tested below.
const signed: Verify = () => true;
const reuseFromMainCheckout = (
  name: string,
  lock: object,
  artifact: { url: string; sha256: string },
  from: string | null,
  to: string,
  verify: Verify = signed,
) => helper.reuseFromMainCheckout(name, lock, artifact, from, to, verify);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const temp = (): string => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'brief-helper-')));
  dirs.push(d);
  return d;
};
const lock = { version: 'v1.2.3', binaryRelativePath: 'tool', teamId: 'ABCDE12345' };
const artifact = { url: 'https://example.invalid/tool.zip', sha256: 'a'.repeat(64) };

function installed(root: string, manifest: object, binary = true): void {
  const dir = join(root, 'resources', 'tool');
  mkdirSync(join(dir, 'Tool.bundle'), { recursive: true });
  writeFileSync(join(dir, '.installed.json'), JSON.stringify(manifest));
  writeFileSync(join(dir, 'Tool.bundle', 'data'), 'resource');
  if (binary) writeFileSync(join(dir, 'tool'), '#!/bin/sh\n', { mode: 0o755 });
}

describe('install-helper reuse from the main checkout', () => {
  it('clones a matching install whole, keeping the executable bit', () => {
    const main = temp(),
      worktree = temp();
    installed(main, { version: 'v1.2.3', sha256: artifact.sha256 });
    expect(reuseFromMainCheckout('tool', lock, artifact, main, worktree)).toBe(true);
    const dest = join(worktree, 'resources', 'tool');
    if (process.platform !== 'win32') expect(statSync(join(dest, 'tool')).mode & 0o111).not.toBe(0);
    expect(readFileSync(join(dest, 'tool'), 'utf8')).toBe('#!/bin/sh\n');
    expect(readFileSync(join(dest, 'Tool.bundle', 'data'), 'utf-8')).toBe('resource');
    expect(JSON.parse(readFileSync(join(dest, '.installed.json'), 'utf-8'))).toEqual({
      version: 'v1.2.3',
      sha256: artifact.sha256,
    });
  });

  it('refuses another version, another sha256, a missing binary or no main checkout', () => {
    const worktree = temp();
    for (const [manifest, binary] of [
      [{ version: 'v1.2.2', sha256: artifact.sha256 }, true],
      [{ version: 'v1.2.3', sha256: 'b'.repeat(64) }, true],
      [{ version: 'v1.2.3', sha256: artifact.sha256 }, false],
    ] as const) {
      const main = temp();
      installed(main, manifest, binary);
      expect(reuseFromMainCheckout('tool', lock, artifact, main, worktree)).toBe(false);
    }
    expect(reuseFromMainCheckout('tool', lock, artifact, null, worktree)).toBe(false);
  });

  it('refuses a symlinked helper directory or binary', () => {
    const worktree = temp(),
      elsewhere = temp();
    installed(elsewhere, { version: 'v1.2.3', sha256: artifact.sha256 });
    const linkedDir = temp();
    mkdirSync(join(linkedDir, 'resources'));
    symlinkSync(
      join(elsewhere, 'resources', 'tool'),
      join(linkedDir, 'resources', 'tool'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    expect(reuseFromMainCheckout('tool', lock, artifact, linkedDir, worktree)).toBe(false);
    const linkedBinary = temp();
    installed(linkedBinary, { version: 'v1.2.3', sha256: artifact.sha256 }, false);
    if (process.platform === 'win32')
      symlinkSync(join(elsewhere, 'resources/tool/Tool.bundle'), join(linkedBinary, 'resources/tool/tool'), 'junction');
    else symlinkSync(join(elsewhere, 'resources', 'tool', 'tool'), join(linkedBinary, 'resources', 'tool', 'tool'));
    expect(reuseFromMainCheckout('tool', lock, artifact, linkedBinary, worktree)).toBe(false);
  });

  it('falls back to downloading, without throwing, when the copy fails', () => {
    const main = temp(),
      worktree = temp();
    installed(main, { version: 'v1.2.3', sha256: artifact.sha256 });
    if (process.platform === 'win32') writeFileSync(join(worktree, 'resources'), 'blocks directory creation');
    else chmodSync(worktree, 0o500);
    try {
      expect(reuseFromMainCheckout('tool', lock, artifact, main, worktree)).toBe(false);
    } finally {
      if (process.platform !== 'win32') chmodSync(worktree, 0o700);
    }
  });

  it('reuses only a lock that pins a team, and only a copy that verifies, removing a copy that does not', () => {
    const main = temp(),
      worktree = temp();
    installed(main, { version: 'v1.2.3', sha256: artifact.sha256 });
    const { teamId: _team, ...unpinned } = lock;
    expect(reuseFromMainCheckout('tool', unpinned, artifact, main, worktree)).toBe(false);
    const seen: string[] = [];
    expect(
      reuseFromMainCheckout('tool', lock, artifact, main, worktree, (dir, bin, team) => {
        seen.push(dir, bin, team);
        return false;
      }),
    ).toBe(false);
    expect(seen).toEqual([join(worktree, 'resources', 'tool'), 'tool', 'ABCDE12345']);
    expect(existsSync(join(worktree, 'resources', 'tool'))).toBe(false);
  });

  it('the real signature check refuses unsigned code, a symlink, and the wrong team', () => {
    const main = temp();
    installed(main, { version: 'v1.2.3', sha256: artifact.sha256 });
    const dir = join(main, 'resources', 'tool');
    // A shell script is not Mach-O, so it is never the upstream binary.
    expect(verifyHelperSignature(dir, 'tool', 'ABCDE12345')).toBe(false);
    // An Apple platform binary is Mach-O and signed, but not by a Developer ID team.
    copyFileSync(process.platform === 'win32' ? process.execPath : '/bin/echo', join(dir, 'tool'));
    expect(verifyHelperSignature(dir, 'tool', 'ABCDE12345')).toBe(false);
    if (process.platform === 'win32') symlinkSync(temp(), join(dir, 'Tool.bundle/link'), 'junction');
    else symlinkSync('/bin/echo', join(dir, 'Tool.bundle', 'link'));
    expect(verifyHelperSignature(dir, 'tool', 'ABCDE12345')).toBe(false);
  });

  it.skipIf(!existsSync(join(process.cwd(), 'resources', 'imsg', '.installed.json')))(
    'the real signature check accepts an installed upstream helper',
    () => {
      const lock = JSON.parse(readFileSync(join(process.cwd(), 'imsg.lock.json'), 'utf-8')) as { teamId: string };
      expect(verifyHelperSignature(join(process.cwd(), 'resources', 'imsg'), 'imsg', lock.teamId)).toBe(true);
      expect(verifyHelperSignature(join(process.cwd(), 'resources', 'imsg'), 'imsg', 'ABCDE12345')).toBe(false);
    },
  );

  it('finds the main checkout from a linked worktree, and none from the main checkout itself', () => {
    const main = temp();
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore' });
    git(main, 'init', '-q');
    git(main, '-c', 'user.email=t@example.test', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init');
    const linked = join(temp(), 'linked');
    git(main, 'worktree', 'add', '-q', linked);
    expect(statSync(mainCheckoutRoot(linked)!, { bigint: true }).ino).toBe(statSync(main, { bigint: true }).ino);
    expect(statSync(mainCheckoutRoot(linked)!, { bigint: true }).dev).toBe(statSync(main, { bigint: true }).dev);
    expect(mainCheckoutRoot(main)).toBeNull();
  });
});

describe('install-helper private GitHub releases', () => {
  const { githubReleaseArgs } = require('../scripts/install-helper.cjs') as {
    githubReleaseArgs: (r: object, dest: string) => string[];
  };

  it('downloads exactly the locked asset through gh', () => {
    expect(
      githubReleaseArgs(
        {
          repo: 'mmarco/brief-slacrawl',
          tag: 'brief-v0.1.0',
          asset: 'slacrawl_0.1.0-brief_universal_darwin_all.tar.gz',
        },
        '/tmp/x.archive',
      ),
    ).toEqual([
      'release',
      'download',
      'brief-v0.1.0',
      '--repo',
      'mmarco/brief-slacrawl',
      '--pattern',
      'slacrawl_0.1.0-brief_universal_darwin_all.tar.gz',
      '--output',
      '/tmp/x.archive',
      '--clobber',
    ]);
  });

  it('refuses a malformed release reference', () => {
    for (const bad of [
      {},
      { repo: 'a', tag: 't', asset: 'x' },
      { repo: 'a/b', tag: 't; rm -rf', asset: 'x' },
      { repo: 'a/b', tag: 't', asset: '*' },
    ]) {
      expect(() => githubReleaseArgs(bad, '/tmp/x')).toThrow();
    }
  });

  it.each(['wacli', 'slacrawl'])('pins both %s downloads to its Brief release repository', (name) => {
    const lock = JSON.parse(readFileSync(join(__dirname, '..', name + '.lock.json'), 'utf-8'));
    expect(lock.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lock.githubRelease.tag).toBe(lock.version);
    for (const pin of [lock, lock.artifacts['win32-arm64']]) {
      const { repo, tag, asset } = pin.githubRelease;
      expect(repo).toBe('mmarco/brief-' + name);
      expect(pin.url).toBe(`https://github.com/${repo}/releases/download/${tag}/${asset}`);
    }
    expect(lock.teamId).toBeUndefined();
  });
});
