import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { physicalSqliteVecPath, sqliteVecPath } from './sqliteVecExtension';

describe('packaged sqlite-vec extension path', () => {
  it('uses the physically unpacked dylib when resolving through app.asar', () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-packaged-vec-'));
    try {
      const native = join(root, 'app.asar.unpacked', 'node_modules', 'sqlite-vec-darwin-arm64', 'vec0.dylib');
      mkdirSync(join(root, 'app.asar.unpacked', 'node_modules', 'sqlite-vec-darwin-arm64'), { recursive: true });
      writeFileSync(native, '');
      expect(
        physicalSqliteVecPath(join(root, 'app.asar', 'node_modules', 'sqlite-vec-darwin-arm64', 'vec0.dylib')),
      ).toBe(native);
      expect(physicalSqliteVecPath(join(root, 'node_modules', 'sqlite-vec-darwin-arm64', 'vec0.dylib'))).toBe(
        join(root, 'node_modules', 'sqlite-vec-darwin-arm64', 'vec0.dylib'),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

vi.mock('sqlite-vec', () => ({ getLoadablePath: () => '/upstream/darwin-arm64/vec0.dylib' }));
it('retains upstream Mac resolution rather than selecting a Windows artifact', () => {
  expect(sqliteVecPath('darwin', 'arm64')).toBe('/upstream/darwin-arm64/vec0.dylib');
  expect(sqliteVecPath('darwin', 'x64')).toBe('/upstream/darwin-arm64/vec0.dylib');
});
it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
  'resolves the built ARM64 DLL without asking the unsupported upstream Windows resolver',
  () => {
    expect(sqliteVecPath('win32', 'arm64')).toMatch(/sqlite-vec-win32-arm64[\\/]build[\\/]vec0\.dll$/);
  },
);
