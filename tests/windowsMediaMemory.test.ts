import { afterAll, beforeAll, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { sampleMediaMemory, MediaMemoryMonitor } from '../src/main/media/media-memory';
import { startOwnedProcess } from '../src/shared/node/ownedProcess';

const nativeHarness = process.platform === 'win32' && process.arch === 'arm64';
const require = createRequire(import.meta.url);
let harnessRoot: string | undefined, harness: string;
beforeAll(() => {
  if (!nativeHarness) return;
  harnessRoot = mkdtempSync(join(tmpdir(), 'brief-memory-ancestry-'));
  harness = join(harnessRoot, 'ancestry.exe');
  const { compilerEnvironment } = require('../scripts/windows/sqlite-vec-compile.cjs');
  const { compiler, env } = compilerEnvironment(require('../resources/sqlite-vec.lock.json'));
  const built = spawnSync(
    compiler,
    [
      '/O2',
      '/MT',
      '/W4',
      '/std:c11',
      '/D_CRT_SECURE_NO_WARNINGS',
      resolve('tests/fixtures/windows-memory-ancestry.c'),
      '/Fo' + join(harnessRoot, 'ancestry.obj'),
      '/Fe' + harness,
      '/link',
      '/MACHINE:ARM64',
      '/Brepro',
      '/INCREMENTAL:NO',
    ],
    { cwd: harnessRoot, env, shell: false, windowsHide: true, encoding: 'utf8' },
  );
  if (built.error || built.status !== 0)
    throw Error('Memory ancestry harness build failed: ' + built.stdout + built.stderr);
  expect(require('../scripts/windows/native-artifact.cjs').requireArm64(harness).arch).toBe('arm64');
}, 30000);
afterAll(() => {
  if (!harnessRoot) return;
  const inside = relative(realpathSync.native(tmpdir()), realpathSync.native(harnessRoot));
  if (!inside || inside.startsWith('..') || isAbsolute(inside)) throw Error('Unsafe ancestry fixture cleanup');
  rmSync(harnessRoot, { recursive: true, force: true, maxRetries: 4 });
});

it.skipIf(!nativeHarness)('excludes unrelated ancestry cycles while preserving reachable roots', () => {
  const result = spawnSync(harness, [], { encoding: 'utf8', windowsHide: true, shell: false, timeout: 5000 });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    unrelatedCycle: 0,
    leadsIntoCycle: 0,
    root: 1,
    descendant: 1,
    other: 0,
    self: 0,
    missing: 0,
    reachableCycle: 1,
    nestedCycle: 1,
    overlapping: 1,
  });
});

it.skipIf(process.platform !== 'win32')(
  'samples actual Windows working sets and preserves empty/invalid distinctions',
  async () => {
    expect(await sampleMediaMemory([])).toBe(0);
    expect(await sampleMediaMemory([process.pid])).toBeGreaterThan(1024 * 1024);
    for (const pid of [0, -1, 1.5, NaN, 0x100000000]) expect(await sampleMediaMemory([pid])).toBeNull();
  },
  15000,
);
it.skipIf(process.platform !== 'win32')(
  'includes an owned host descendant once when roots overlap',
  async () => {
    const owner = startOwnedProcess({
      file: process.execPath,
      args: [
        '-e',
        'global.held=Buffer.alloc(64*1024*1024,1);process.stdout.write(JSON.stringify({pid:process.pid})+"\\n");setInterval(()=>{global.held[0]=1},1000);',
      ],
    });
    let stdout = '';
    owner.child.stdout!.on('data', (bytes: Buffer) => {
      stdout += bytes.toString();
    });
    owner.child.stderr!.resume();
    owner.child.stdin!.end();
    try {
      await expect.poll(() => stdout.includes('\n')).toBe(true);
      const actualPid = (JSON.parse(stdout.trim()) as { pid: number }).pid;
      expect(actualPid).not.toBe(owner.child.pid);
      const first = await sampleMediaMemory([owner.child.pid!]);
      expect(first).toBeGreaterThanOrEqual(64 * 1024 * 1024);
      const overlapping = await sampleMediaMemory([owner.child.pid!, actualPid, actualPid]);
      expect(overlapping).not.toBeNull();
      expect(Math.abs(overlapping! - first!)).toBeLessThan(8 * 1024 * 1024);
      const monitor = new MediaMemoryMonitor(
        () => [owner.child.pid!],
        () => {
          void owner.terminate();
        },
        undefined,
        32 * 1024 * 1024,
      );
      await monitor.poll();
      expect(monitor.samples).toBe(1);
      expect(monitor.peak).toBeGreaterThanOrEqual(64 * 1024 * 1024);
      expect((await owner.result).code).toBe(130);
      monitor.stop();
    } finally {
      await owner.terminate();
    }
  },
  30000,
);
