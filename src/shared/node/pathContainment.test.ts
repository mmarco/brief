/**
 * add-personal-test-profiles design D12: the one path rule of the live test send guard and of the launch checks of the
 * personal test profiles. Temporary directories only.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ignoresCase, pathInside, physicalPath, physicallyInside, physicallySame, samePath } from './pathContainment';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'brief-path-rule-')));
  made.push(dir);
  return dir;
}

describe('the lexical rule (no file system access)', () => {
  it('ignores case on macOS and Windows only', () => {
    expect(ignoresCase('darwin')).toBe(true);
    expect(ignoresCase('win32')).toBe(true);
    expect(ignoresCase('linux')).toBe(false);
    expect(pathInside('/a/personal/live', '/a/personal/LIVE/x', 'darwin')).toBe(true);
    expect(pathInside('/a/personal/live', '/a/personal/LIVE/x', 'linux')).toBe(false);
    expect(samePath('/a/Personal', '/a/personal', 'win32')).toBe(true);
    expect(samePath('/a/Personal', '/a/personal', 'linux')).toBe(false);
  });

  it('accepts the directory itself and a path below it, and refuses a sibling with the same prefix', () => {
    expect(pathInside('/a/live', '/a/live', 'linux')).toBe(true);
    expect(pathInside('/a/live', '/a/live/b/c', 'linux')).toBe(true);
    expect(pathInside('/a/live', '/a/live-copy', 'linux')).toBe(false);
    expect(pathInside('/a/live', '/a', 'linux')).toBe(false);
    expect(pathInside('/a/live', '/a/live/../other', 'linux')).toBe(false);
    // A name that starts with two dots is a child, not a parent.
    expect(pathInside('/a/live', '/a/live/..hidden', 'linux')).toBe(true);
  });
});

describe('the physical rule', () => {
  it('gives the on-disk case of an existing path, and keeps the part that does not exist', () => {
    const base = tempDir();
    mkdirSync(join(base, 'personal', 'live'), { recursive: true });
    if (ignoresCase()) expect(physicalPath(join(base, 'PERSONAL', 'LIVE'))).toBe(join(base, 'personal', 'live'));
    expect(physicalPath(join(base, 'personal', 'live', 'absent', 'x'))).toBe(
      join(base, 'personal', 'live', 'absent', 'x'),
    );
  });

  it('finds a case variant of a directory inside it on a file system that ignores case', () => {
    const base = tempDir();
    const live = join(base, 'personal', 'live');
    mkdirSync(live, { recursive: true });
    expect(physicallyInside(live, join(base, 'personal', 'LIVE'))).toBe(ignoresCase());
    expect(physicallyInside(live, join(base, 'Personal', 'Live', 'sub'))).toBe(ignoresCase());
  });

  it('follows a link to the directory', () => {
    const base = tempDir();
    const live = join(base, 'live');
    mkdirSync(live);
    symlinkSync(live, join(base, 'link'));
    expect(physicallyInside(live, join(base, 'link'))).toBe(true);
    expect(physicallySame(live, join(base, 'link'))).toBe(true);
    expect(physicallySame(live, base)).toBe(false);
  });
});
