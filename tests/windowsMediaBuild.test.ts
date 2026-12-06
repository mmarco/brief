import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { mediaBuildInputs } = require('../scripts/windows/media-build.cjs') as {
  mediaBuildInputs: () => {
    target: string;
    vpx: Record<string, unknown>;
    opus: Record<string, unknown>;
    toolchainLock: string;
  };
};
it('locks the Windows build to baseline ARM64 instructions without optional unconditional SVE dispatch', () => {
  const recipe = mediaBuildInputs();
  expect(recipe.target).toBe('win32-arm64');
  expect(recipe.vpx).toMatchObject({
    cpuBaseline: 'armv8-a',
    runtimeCpuDetect: false,
    neonDotprod: false,
    neonI8mm: false,
    sve: false,
    sve2: false,
  });
  expect(recipe.opus).toMatchObject({ runtimeCpuDetect: false, intrinsics: false });
  expect(recipe.toolchainLock).toBe('resources/windows-media-toolchain.lock.json');
});
