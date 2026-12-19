import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
const require = createRequire(import.meta.url);
const config = parse(readFileSync('electron-builder.yml', 'utf8'));
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
describe('Windows ARM64 packaging', () => {
  it('offers explicit native publish-disabled package commands', () => {
    for (const name of ['package:win:arm64', 'package:win:arm64:dir'])
      expect(pkg.scripts[name]).toContain('scripts/windows/package.cjs');
  });
  // Value: protects=gate-dev-switches-at-build-time (review of the branch: the Windows package was built with
  // development switches, so `Brief.exe --brief-env=…` still worked); fails_when=the Windows package prepares its
  // bundle as the Electron specs do.
  it('prepares its bundle as a package, without development switches', () => {
    const { windowsPreparationArgs } = require('../scripts/windows/package.cjs');
    expect(windowsPreparationArgs('/repo')).toEqual([join('/repo', 'scripts/e2e-prepare.cjs'), '--package']);
  });
  it('separates Mac resources and copies only the Windows allowlist', () => {
    expect(config.extraResources ?? []).toEqual([]);
    expect(config.mac.extraResources.map((r: { to: string }) => r.to)).toContain('imsg');
    expect(config.win.extraResources.map((r: { to: string }) => r.to).sort()).toEqual([
      'media-notices',
      'ollama',
      'pdfjs-host',
      'reader-media',
      'windows-package-manifest.json',
    ]);
  });
  it('stages an unsigned ARM64 per-user installer without profile deletion or launch', () => {
    expect(config.win.target).toEqual([{ target: 'nsis', arch: ['arm64'] }]);
    expect(config.win.requestedExecutionLevel).toBe('asInvoker');
    expect(config.win.signExecutable).toBe(false);
    expect(config.nsis).toMatchObject({
      perMachine: false,
      oneClick: true,
      allowElevation: false,
      deleteAppDataOnUninstall: false,
      runAfterFinish: false,
      packElevateHelper: false,
    });
    expect(config.directories.output).toBe('release');
  });
  it('keeps every Windows native file outside ASAR', () => {
    expect(config.asarUnpack).toContain('**/brief-windows-file-facts/build/*.node');
    expect(config.asarUnpack).toContain('**/brief-windows-process-host/build/*.exe');
    expect(config.asarUnpack).toContain('**/brief-sqlite-vec-win32-arm64/build/*.dll');
  });
  it('commits a fail-closed resource contract with no Apple resources', () => {
    const p = 'resources/windows-package-manifest.json';
    expect(existsSync(p)).toBe(true);
    const manifest = JSON.parse(readFileSync(p, 'utf8'));
    expect(manifest.target).toBe('win32-arm64');
    expect(manifest.appleResources).toEqual([]);
    expect(manifest.helpers).toEqual([{ path: 'ollama/ollama.exe', lock: 'ollama.lock.json' }]);
    expect(config.win.extraResources).toContainEqual({
      from: 'resources/ollama',
      to: 'ollama',
      filter: ['ollama.exe'],
    });
  });
  it('rejects missing and changed staged resources using exact lock bytes', () => {
    const { verifyWindowsResources } = require(resolve('scripts/windows/package-resources.cjs'));
    const root = mkdtempSync(join(tmpdir(), 'brief-package-contract-Ω & '));
    try {
      expect(() => verifyWindowsResources(root)).toThrow(/missing/);
      mkdirSync(join(root, 'reader-media'), { recursive: true });
      writeFileSync(join(root, 'reader-media/untrusted.exe'), 'untrusted');
      expect(() => verifyWindowsResources(root)).toThrow(/hash|missing/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform !== 'win32' || process.arch !== 'arm64')(
    'accepts all actual pinned Windows staging resources',
    () => {
      const { verifyWindowsResources } = require(resolve('scripts/windows/package-resources.cjs'));
      const verified = verifyWindowsResources(resolve('resources'));
      expect(verified.length).toBeGreaterThan(420);
      expect(verified.some((row: { path: string }) => row.path === 'pdfjs-host/brief-host.js')).toBe(true);
    },
  );
  it('pins an NSIS-decodable compression filter and removes signing inputs from child tools', () => {
    const { windowsPackagingEnv } = require(resolve('scripts/windows/package.cjs'));
    const parent = {
      ELECTRON_BUILDER_7Z_FILTER: 'ARM64',
      CSC_LINK: 'test-sentinel',
      WIN_CSC_KEY_PASSWORD: 'test-sentinel',
      PATH: 'owned-path',
    };
    const env = windowsPackagingEnv(parent);
    expect(env).toMatchObject({
      ELECTRON_BUILDER_7Z_FILTER: 'BCJ',
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      PATH: 'owned-path',
    });
    expect(env.CSC_LINK).toBeUndefined();
    expect(env.WIN_CSC_KEY_PASSWORD).toBeUndefined();
    expect(parent.CSC_LINK).toBe('test-sentinel');
  });
});
