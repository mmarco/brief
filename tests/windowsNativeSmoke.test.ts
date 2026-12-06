import { afterEach, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Report {
  packages: Record<string, string>;
  versions: Record<string, string>;
  ok: boolean;
  arch: string;
  runtime: string;
  sqlite: { wal: boolean; fts: boolean; vectorQuery: boolean; version: string; vectorVersion: string };
  images: { sharp: boolean; resvg: boolean };
  build: { esbuild: boolean; rollup: boolean; oxide: boolean; lightningcss: boolean };
  files: { handleIdentity: boolean };
  missingLibraries: { component: string; code: string }[];
  artifacts: { component: string; arch: string; sha256: string }[];
}
const require = createRequire(import.meta.url);
const owned: string[] = [];
afterEach(() => {
  for (const path of owned.splice(0)) rmSync(path, { recursive: true, force: true, maxRetries: 4 });
});
function profile() {
  const dir = mkdtempSync(join(tmpdir(), 'brief-native-smoke-'));
  owned.push(dir);
  return dir;
}
function smoke(options: { runtime: string; profileDir: string; sqliteBindingOverride?: string }): Promise<Report> {
  const api = require('../scripts/windows/native-smoke.cjs') as {
    smokeNativeRuntime(options: {
      target: string;
      runtime: string;
      profileDir: string;
      sqliteBindingOverride?: string;
    }): Promise<Report>;
  };
  return api.smokeNativeRuntime({ target: 'win32-arm64', ...options });
}
it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64').each(['node', 'electron'])(
  'performs actual locked native operations in %s ARM64 with an owned empty profile',
  async (runtime) => {
    const report = await smoke({ runtime, profileDir: profile() });
    expect(report.missingLibraries).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.arch).toBe('arm64');
    expect(report.runtime).toBe(runtime);
    expect(report.versions.electron).toBe(runtime === 'electron' ? '44.3.0' : undefined);
    expect(report.packages).toEqual({
      'better-sqlite3': '13.0.3',
      'sqlite-vec': '0.1.9',
      'brief-sqlite-vec-win32-arm64': '0.1.9',
      'brief-windows-file-facts': '1.0.0',
      sharp: '0.35.5',
      '@resvg/resvg-js': '2.6.2',
      esbuild: '0.28.2',
      rollup: '4.60.3',
      '@tailwindcss/oxide': '4.3.3',
      lightningcss: '1.32.0',
    });
    expect(report.sqlite).toMatchObject({ wal: true, fts: true, vectorQuery: true, vectorVersion: 'v0.1.9' });
    expect(report.images).toEqual({ sharp: true, resvg: true });
    expect(report.files).toEqual({ handleIdentity: true });
    expect(report.build).toEqual({ esbuild: true, rollup: true, oxide: true, lightningcss: true });
    expect(report.artifacts.length).toBeGreaterThanOrEqual(7);
    expect(report.artifacts.every((a) => a.arch === 'arm64' && /^[a-f0-9]{64}$/.test(a.sha256))).toBe(true);
  },
  60_000,
);

it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
  'names and refuses an actual x64 SQLite binary before declaring ARM64 success',
  async () => {
    const report = await smoke({
      runtime: 'node',
      profileDir: profile(),
      sqliteBindingOverride: join(process.cwd(), 'node_modules/better-sqlite3/prebuilds/win32-x64.node'),
    });
    expect(report.ok).toBe(false);
    expect(report.missingLibraries).toContainEqual({
      component: 'better-sqlite3',
      code: 'native-architecture-mismatch',
    });
  },
  60_000,
);
