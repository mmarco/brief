/**
 * scripts/check-install.cjs: `npm test` refuses a node_modules that does not
 * match package-lock.json (remove-unused-deps-check-install, design D1).
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { join } from 'node:path';

type Entry = { version?: string; optional?: boolean; link?: boolean; resolved?: string };
type Lock = { packages?: Record<string, Entry> };
const require = createRequire(import.meta.url);
const { staleInstall, diskVersion } = require('../scripts/check-install.cjs') as {
  staleInstall: (lock: Lock, installed: Lock | null, onDisk?: (path: string) => string | null | undefined) => string[];
  diskVersion: (root: string) => (path: string) => string | null;
};

const lock: Lock = {
  packages: {
    '': { version: '1.0.0' },
    'node_modules/clsx': { version: '2.1.1' },
    'node_modules/react': { version: '19.0.0' },
    'node_modules/@esbuild/linux-x64': { version: '0.25.0', optional: true },
    'node_modules/brief-native': { resolved: 'src/native', link: true },
  },
};
const clean = (): Lock => ({
  packages: {
    'node_modules/clsx': { version: '2.1.1' },
    'node_modules/react': { version: '19.0.0' },
    'node_modules/brief-native': { resolved: 'src/native', link: true },
  },
});

describe('staleInstall', () => {
  it('reports nothing for a matching pair', () => {
    expect(staleInstall(lock, clean())).toEqual([]);
  });

  it('reports a missing non-optional package by name', () => {
    const installed = clean();
    delete installed.packages!['node_modules/clsx'];
    expect(staleInstall(lock, installed)).toEqual(['node_modules/clsx is missing']);
  });

  it('reports a version mismatch', () => {
    const installed = clean();
    installed.packages!['node_modules/react'] = { version: '18.3.1' };
    const problems = staleInstall(lock, installed);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('node_modules/react');
    expect(problems[0]).toContain('18.3.1');
    expect(problems[0]).toContain('19.0.0');
  });

  it('ignores a missing optional package', () => {
    // clean() never had the optional esbuild binary.
    expect(staleInstall(lock, clean())).toEqual([]);
  });

  it('checks a link entry by presence only', () => {
    const installed = clean();
    installed.packages!['node_modules/brief-native'] = { link: true, version: 'whatever' };
    expect(staleInstall(lock, installed)).toEqual([]);
    delete installed.packages!['node_modules/brief-native'];
    expect(staleInstall(lock, installed)).toEqual(['node_modules/brief-native is missing']);
  });

  it('ignores the root entry', () => {
    const installed = clean();
    expect(installed.packages!['']).toBeUndefined();
    expect(staleInstall({ packages: { '': { version: '9.9.9' } } }, installed)).toEqual([]);
  });

  it('reports a missing installed record', () => {
    expect(staleInstall(lock, null)).toEqual(['node_modules/.package-lock.json is missing']);
  });

  // npm's record still lists a package after its folder was removed by hand,
  // and Node then resolves it from the main checkout one directory up: the
  // on-disk look-up is what catches that.
  it('reports a package whose folder is gone or at another version on disk', () => {
    const disk = (versions: Record<string, string | null>) => (key: string) =>
      key in versions ? versions[key]! : undefined;
    expect(staleInstall(lock, clean(), disk({ 'node_modules/clsx': null }))).toEqual([
      'node_modules/clsx is missing from disk',
    ]);
    expect(staleInstall(lock, clean(), disk({ 'node_modules/react': '18.3.1' }))).toEqual([
      'node_modules/react is 18.3.1 on disk, the lock wants 19.0.0',
    ]);
    expect(
      staleInstall(lock, clean(), disk({ 'node_modules/brief-native': 'unversioned', 'node_modules/clsx': '2.1.1' })),
    ).toEqual([]);
  });

  it('reads a version from disk, and null for a folder that is gone', () => {
    const read = diskVersion(join(import.meta.dirname, '..'));
    expect(read('node_modules/vitest')).toMatch(/^\d+\.\d+\.\d+/);
    expect(read('node_modules/no-such-package-for-this-test')).toBeNull();
  });
});
