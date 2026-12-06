/**
 * Task 14.9: no tracked source file carries a raw control byte (NUL or any
 * other below 0x20 but tab, newline and carriage return). Tools read such a
 * file as binary (`file` says "data", grep may skip it), so a search can
 * silently miss code in it. Where one is meant, write its escape (`\u0000`).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const TEXT = /\.(ts|tsx|mts|cts|js|mjs|cjs|sql|md|json|css|html|sh|yml|yaml)$/;

function sourceFiles(root: string): string[] {
  const roots = ['src', 'tests', 'e2e', 'scripts', 'seeds', 'docs'];
  const archiveIndex = existsSync(join(root, '.git')) ? undefined : mkdtempSync(join(tmpdir(), 'brief-source-index-'));
  try {
    // In a source archive, enumerate the distributed files with Git's normal ignore rules.
    // An empty temporary repository keeps generated build and test outputs out of the list.
    const args = archiveIndex
      ? ['--git-dir', archiveIndex, '--work-tree', root, 'ls-files', '--others', '--exclude-standard']
      : ['ls-files', '--cached'];
    if (archiveIndex) execFileSync('git', ['init', '--bare', '--quiet', '--template=', archiveIndex]);
    return execFileSync('git', [...args, '-z', '--', ...roots], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter((f) => TEXT.test(f));
  } finally {
    if (archiveIndex) rmSync(archiveIndex, { recursive: true, force: true });
  }
}

describe('source files are text', () => {
  it('no source, test, script or doc file contains a raw control byte', () => {
    const files = sourceFiles(ROOT);
    expect(files.length).toBeGreaterThan(100);
    const control = (bytes: Buffer): boolean => bytes.some((b) => b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d);
    expect(
      files.filter((f) => {
        const path = join(ROOT, f);
        return !lstatSync(path).isFile() || control(readFileSync(path));
      }),
    ).toEqual([]);
  });
});
