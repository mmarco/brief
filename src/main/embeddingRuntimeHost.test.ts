import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true, getAppPath: () => '/app' } }));
const { ollamaRuntimePlan, createMainEmbeddingRuntime } = await import('./embeddingRuntimeHost.js');
const { OLLAMA_ORIGIN } = await import('./localOllama.js');

const base = {
  platform: 'darwin' as const,
  projectDir: '/repo',
  resourcesPath: '/Brief.app/Contents/Resources',
  userData: '/profile',
};

describe('ollamaRuntimePlan (self-contained-mac-install D4)', () => {
  it('runs the packaged copy in a packaged build, whatever its environment says', () => {
    expect(ollamaRuntimePlan({ ...base, env: { BRIEF_OLLAMA_BINARY: '/x/ollama' }, devBuild: false })).toEqual({
      kind: 'bundled',
      binaryPath: join(base.resourcesPath, 'ollama', 'ollama'),
      modelsDir: join('/profile', 'models', 'ollama'),
      probeExternal: true,
    });
  });
  it('runs the checkout copy in a dev build, never the dev bundle', () => {
    expect(ollamaRuntimePlan({ ...base, env: {}, devBuild: true })).toMatchObject({
      kind: 'bundled',
      binaryPath: resolve('/repo', 'resources', 'ollama', 'ollama'),
      probeExternal: true,
    });
  });
  it('a dev override uses only that binary and skips the standard address', () => {
    expect(
      ollamaRuntimePlan({ ...base, env: { BRIEF_OLLAMA_BINARY: '/missing/ollama' }, devBuild: true }),
    ).toMatchObject({ kind: 'bundled', binaryPath: '/missing/ollama', probeExternal: false });
  });
  it('treats a blank dev override as no override', () => {
    expect(ollamaRuntimePlan({ ...base, env: { BRIEF_OLLAMA_BINARY: ' ' }, devBuild: true })).toMatchObject({
      binaryPath: resolve('/repo', 'resources', 'ollama', 'ollama'),
      probeExternal: true,
    });
  });
  it.each([true, false])('uses the Windows ARM64 helper with devBuild=%s', (devBuild) => {
    expect(ollamaRuntimePlan({ ...base, platform: 'win32', arch: 'arm64', env: {}, devBuild })).toEqual({
      kind: 'bundled',
      binaryPath: devBuild
        ? resolve('/repo', 'resources', 'ollama', 'ollama.exe')
        : join(base.resourcesPath, 'ollama', 'ollama.exe'),
      modelsDir: join('/profile', 'models', 'ollama'),
      probeExternal: true,
    });
  });
  it('keeps unbundled targets external', () => {
    expect(ollamaRuntimePlan({ ...base, platform: 'win32', arch: 'x64', env: {}, devBuild: false })).toEqual({
      kind: 'external',
    });
  });
});

describe('createMainEmbeddingRuntime', () => {
  it('an external plan answers with the standard address and spawns nothing', async () => {
    const runtime = createMainEmbeddingRuntime({ kind: 'external' });
    await expect(runtime.ensure()).resolves.toEqual({ origin: OLLAMA_ORIGIN, owner: 'external' });
    expect(runtime.current()).toBe(OLLAMA_ORIGIN);
    await runtime.stop();
  });
});
