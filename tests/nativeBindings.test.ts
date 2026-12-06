/**
 * Brief's native bindings must match their sources (scripts/native-bindings.cjs).
 *
 * The last test checks this checkout's own builds: a `.node` built from older
 * sources left Apple Calendar and Contacts unable to connect, with nothing in
 * the log, while the rebuild step reported success (2026-09-21).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

interface Target {
  electron: string;
  arch: string;
}
const bindings = createRequire(import.meta.url)('../scripts/native-bindings.cjs') as {
  ROOT: string;
  BINDINGS: { name: string; dir: string; artifact: string }[];
  nativeBindingsFor(platform: string, arch: string): { name: string; dir: string; artifact: string }[];
  sourceHash(dir: string, target: Target): string;
  declaredExports(dir: string): string[];
  missingExports(binary: Buffer, names: string[]): string[];
  writeStamp(dir: string, hash: string): void;
  electronTarget(): Target;
  staleReason(dir: string, artifact: string, target: Target): string | null;
};

const TARGET: Target = { electron: '44.3.0', arch: 'arm64' };
const ARTIFACT = 'build/Release/fake.node';
/** A binary as the linker leaves it: export names among other NUL-terminated strings. */
const binary = (...names: string[]): Buffer => Buffer.from(`\0junk\0${names.join('\0')}\0tail\0`, 'utf8');

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-native-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'build', 'Release'), { recursive: true });
  writeFileSync(join(dir, 'binding.gyp'), '{"targets":[]}');
  writeFileSync(join(dir, 'package.json'), '{"name":"fake"}');
  writeFileSync(join(dir, 'src', 'fake.mm'), 'exports.Set("getAuthStatus", a);\n  exports.Set( "listCalendars", b);');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('native binding stamps', () => {
  it('reads every exports.Set name from the sources', () => {
    expect(bindings.declaredExports(dir)).toEqual(['getAuthStatus', 'listCalendars']);
  });

  it('finds an export only as a whole NUL-terminated string', () => {
    expect(
      bindings.missingExports(binary('getAuthStatus', 'listCalendars'), ['getAuthStatus', 'listCalendars']),
    ).toEqual([]);
    expect(bindings.missingExports(binary('getAuthStatus', 'listCalendarsFoo'), ['listCalendars'])).toEqual([
      'listCalendars',
    ]);
  });

  it('hashes the sources, the Electron version and the arch', () => {
    const base = bindings.sourceHash(dir, TARGET);
    expect(bindings.sourceHash(dir, TARGET)).toBe(base);
    expect(bindings.sourceHash(dir, { ...TARGET, electron: '45.0.0' })).not.toBe(base);
    expect(bindings.sourceHash(dir, { ...TARGET, arch: 'x64' })).not.toBe(base);
    writeFileSync(join(dir, 'src', 'fake.mm'), 'exports.Set("getAuthStatus", a);');
    expect(bindings.sourceHash(dir, TARGET)).not.toBe(base);
  });

  it('counts a new source file and a binding.gyp edit as changes', () => {
    const base = bindings.sourceHash(dir, TARGET);
    writeFileSync(join(dir, 'src', 'helper.h'), '#pragma once');
    const withHeader = bindings.sourceHash(dir, TARGET);
    expect(withHeader).not.toBe(base);
    writeFileSync(join(dir, 'binding.gyp'), '{"targets":[{}]}');
    expect(bindings.sourceHash(dir, TARGET)).not.toBe(withHeader);
  });

  it('says why a build is stale, and null once it is current', () => {
    expect(bindings.staleReason(dir, ARTIFACT, TARGET)).toBe('missing');
    writeFileSync(join(dir, ARTIFACT), binary('getAuthStatus', 'listCalendars'));
    expect(bindings.staleReason(dir, ARTIFACT, TARGET)).toBe('unstamped');
    bindings.writeStamp(dir, bindings.sourceHash(dir, TARGET));
    expect(bindings.staleReason(dir, ARTIFACT, TARGET)).toBeNull();
    // The 2026-09-21 failure: a function added to the source after the build.
    writeFileSync(
      join(dir, 'src', 'fake.mm'),
      'exports.Set("getAuthStatus", a); exports.Set("listCalendars", b); exports.Set("listSources", c);',
    );
    expect(bindings.staleReason(dir, ARTIFACT, TARGET)).toBe('changed');
  });

  it('flags a stamped binary that lacks a declared export', () => {
    writeFileSync(join(dir, ARTIFACT), binary('getAuthStatus'));
    bindings.writeStamp(dir, bindings.sourceHash(dir, TARGET));
    expect(bindings.staleReason(dir, ARTIFACT, TARGET)).toBe('exports');
  });
});

describe('which bindings a platform builds', () => {
  it('builds the macOS web-authentication binding only on macOS', () => {
    expect(bindings.nativeBindingsFor('darwin', 'arm64').map((b) => b.name)).toContain('brief-mac-web-auth-native');
    expect(bindings.nativeBindingsFor('win32', 'arm64').map((b) => b.name)).not.toContain('brief-mac-web-auth-native');
  });
});

describe('this checkout', () => {
  // Only macOS owns these bindings; missing artifacts on Mac are failures.
  it.skipIf(
    process.platform !== 'darwin' || !existsSync(join(bindings.ROOT, 'node_modules', 'electron', 'package.json')),
  )('has native bindings built from their current sources (else run npm run rebuild:electron)', () => {
    const target = bindings.electronTarget();
    const stale = bindings
      .nativeBindingsFor(process.platform, process.arch)
      .map((b) => ({ name: b.name, reason: bindings.staleReason(join(bindings.ROOT, b.dir), b.artifact, target) }))
      .filter((b) => b.reason !== null);
    expect(stale).toEqual([]);
  });
});
