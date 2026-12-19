import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createEmbeddingRuntime, type RuntimeChild, type SpawnFn } from './embeddingRuntime';
import { EMBEDDING_MODELS } from '../shared/web/embeddingModels';

const COMPATIBLE = EMBEDDING_MODELS['nomic-embed-text-v1.5'].verifiedOllamaVersion;
const EXTERNAL = 'http://127.0.0.1:11434';

class FakeChild extends EventEmitter implements RuntimeChild {
  readonly stderr = new EventEmitter();
  readonly signals: (NodeJS.Signals | undefined)[] = [];
  kill(signal?: NodeJS.Signals): boolean {
    this.signals.push(signal);
    queueMicrotask(() => this.emit('exit', null, signal ?? 'SIGTERM'));
    return true;
  }
}

interface Harness {
  spawn: SpawnFn & { mock: { calls: Parameters<SpawnFn>[] } };
  children: FakeChild[];
  serving: Set<string>;
}
/** `onSpawn` decides what each spawned child does; by default it starts serving on its OLLAMA_HOST. */
function harness(onSpawn?: (child: FakeChild, origin: string, index: number) => void): Harness {
  const children: FakeChild[] = [];
  const serving = new Set<string>();
  const spawn = vi.fn<SpawnFn>((_command, _args, options) => {
    const child = new FakeChild();
    const origin = `http://${options.env.OLLAMA_HOST}`;
    children.push(child);
    child.on('exit', () => serving.delete(origin));
    if (onSpawn) onSpawn(child, origin, children.length - 1);
    else serving.add(origin);
    return child;
  });
  return { spawn, children, serving };
}
function runtimeFor(
  h: Harness,
  options: { external?: string | null; ports?: number[]; readyDeadlineMs?: number; baseEnv?: NodeJS.ProcessEnv } = {},
) {
  const ports = [...(options.ports ?? [50001, 50002, 50003])];
  return createEmbeddingRuntime({
    probe: async (origin) => {
      if (origin === EXTERNAL) return options.external ? { version: options.external } : null;
      return h.serving.has(origin) ? { version: COMPATIBLE } : null;
    },
    spawn: h.spawn,
    freePort: async () => ports.shift() ?? 59999,
    binaryPath: '/app/Resources/ollama/ollama',
    modelsDir: '/profile/models/ollama',
    readyDeadlineMs: options.readyDeadlineMs ?? 500,
    pollMs: 5,
    baseEnv: options.baseEnv ?? { PATH: '/usr/bin:/bin', HOME: '/Users/someone' },
  });
}

describe('createEmbeddingRuntime (self-contained-mac-install D4)', () => {
  it("uses the user's compatible Ollama on 11434 and spawns nothing", async () => {
    const h = harness();
    const runtime = runtimeFor(h, { external: COMPATIBLE });
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'external', origin: EXTERNAL });
    expect(runtime.current()).toBe(EXTERNAL);
    expect(h.spawn).not.toHaveBeenCalled();
  });

  it('spawns the bundled runtime on a free loopback port with a minimal environment when nothing answers', async () => {
    const h = harness();
    const runtime = runtimeFor(h, {
      baseEnv: {
        PATH: '/usr/bin:/bin',
        HOME: '/Users/someone',
        ANTHROPIC_API_KEY: 'sk-ant-secret',
        LLMAPI_API_KEY: 'llm-secret',
        BRIEF_DEV_PROJECT_DIR: '/checkout',
        OLLAMA_HOST: '0.0.0.0:11434',
      },
    });
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50001' });
    expect(h.spawn).toHaveBeenCalledTimes(1);
    const [command, args, options] = h.spawn.mock.calls[0]!;
    expect(command).toBe('/app/Resources/ollama/ollama');
    expect(args).toEqual(['serve']);
    expect(options.env).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/someone',
      OLLAMA_HOST: '127.0.0.1:50001',
      OLLAMA_MODELS: '/profile/models/ollama',
    });
    expect(options.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(options.env).not.toHaveProperty('LLMAPI_API_KEY');
    expect(runtime.current()).toBe('http://127.0.0.1:50001');
    // A second need reuses the live child.
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50001' });
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it('isolates the Windows helper home and keeps system paths without provider credentials', async () => {
    const h = harness();
    const runtime = runtimeFor(h, {
      baseEnv: { SystemRoot: 'C:/Windows', TEMP: 'C:/Temp', USERPROFILE: 'C:/User', OPENROUTER_API_KEY: 'secret' },
    });
    await runtime.ensure();
    const env = h.spawn.mock.calls[0]![2].env;
    expect(env).toMatchObject({ SystemRoot: 'C:/Windows', USERPROFILE: '/profile/models/ollama', TEMP: 'C:/Temp' });
    expect(env).not.toHaveProperty('OPENROUTER_API_KEY');
    await runtime.stop();
  });

  it('spawns the bundled runtime when 11434 answers with an incompatible version', async () => {
    const h = harness();
    const runtime = runtimeFor(h, { external: '0.1.0' });
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50001' });
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it('retries once on a new port when the first free port is taken (EADDRINUSE)', async () => {
    const h = harness((child, origin, index) => {
      if (index === 0)
        queueMicrotask(() => {
          child.stderr.emit('data', 'Error: listen tcp 127.0.0.1:50001: bind: address already in use\n');
          child.emit('exit', 1, null);
        });
      else h.serving.add(origin);
    });
    const runtime = runtimeFor(h);
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50002' });
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(h.spawn.mock.calls[1]![2].env.OLLAMA_HOST).toBe('127.0.0.1:50002');
  });

  it('gives up after one port retry', async () => {
    const h = harness((child) =>
      queueMicrotask(() => {
        child.stderr.emit('data', 'bind: address already in use');
        child.emit('exit', 1, null);
      }),
    );
    const runtime = runtimeFor(h);
    await expect(runtime.ensure()).rejects.toThrow('runtime-start-failed');
    expect(h.spawn).toHaveBeenCalledTimes(2);
    expect(runtime.current()).toBeNull();
  });

  it('kills the child and rejects with runtime-start-failed when it is not ready by the deadline', async () => {
    const h = harness(() => {});
    const runtime = runtimeFor(h, { readyDeadlineMs: 30 });
    await expect(runtime.ensure()).rejects.toThrow('runtime-start-failed');
    expect(h.children[0]!.signals.length).toBeGreaterThan(0);
    expect(runtime.current()).toBeNull();
  });

  it('rejects with runtime-start-failed when the binary is missing, without a port retry', async () => {
    const h = harness((child) =>
      queueMicrotask(() => child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }))),
    );
    const runtime = runtimeFor(h);
    await expect(runtime.ensure()).rejects.toThrow('runtime-start-failed');
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it('a crash clears current() and nothing respawns until the next ensure()', async () => {
    const h = harness();
    const changes: (string | null)[] = [];
    const runtime = runtimeFor(h);
    runtime.onChange((origin) => changes.push(origin));
    await runtime.ensure();
    h.children[0]!.emit('exit', 2, null);
    expect(runtime.current()).toBeNull();
    expect(changes).toEqual(['http://127.0.0.1:50001', null]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(h.spawn).toHaveBeenCalledTimes(1);
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50002' });
    expect(h.spawn).toHaveBeenCalledTimes(2);
  });

  it('stop() kills only a child it spawned', async () => {
    const external = harness();
    const userOwned = runtimeFor(external, { external: COMPATIBLE });
    await userOwned.ensure();
    await userOwned.stop();
    expect(external.spawn).not.toHaveBeenCalled();

    const h = harness();
    const runtime = runtimeFor(h);
    await runtime.ensure();
    await runtime.stop();
    expect(h.children[0]!.signals).toEqual(['SIGTERM']);
    expect(runtime.current()).toBeNull();
    await expect(runtime.ensure()).rejects.toThrow('runtime-start-failed');
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  // Value: protects=embedding-model-settings "Brief provides the embedding runtime" (the user's own Ollama is preferred);
  // fails_when=Brief keeps its own runtime after the user's Ollama comes up, so Retry cannot reach the user's models;
  // seam=createEmbeddingRuntime ensure()
  it("switches to the user's Ollama when it comes up after Brief started its own, stopping only Brief's child", async () => {
    const h = harness();
    let external: string | null = null;
    const runtime = createEmbeddingRuntime({
      probe: async (origin) => {
        if (origin === EXTERNAL) return external ? { version: external } : null;
        return h.serving.has(origin) ? { version: COMPATIBLE } : null;
      },
      spawn: h.spawn,
      freePort: async () => 50001,
      binaryPath: '/app/Resources/ollama/ollama',
      modelsDir: '/profile/models/ollama',
      readyDeadlineMs: 500,
      pollMs: 5,
      baseEnv: {},
    });
    const changes: (string | null)[] = [];
    runtime.onChange((origin) => changes.push(origin));
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50001' });

    // Still absent: the same origin, no restart.
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50001' });
    expect(h.spawn).toHaveBeenCalledTimes(1);
    expect(h.children[0]!.signals).toEqual([]);

    external = COMPATIBLE;
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'external', origin: EXTERNAL });
    expect(h.children[0]!.signals).toEqual(['SIGTERM']);
    expect(runtime.current()).toBe(EXTERNAL);
    expect(changes).toEqual(['http://127.0.0.1:50001', EXTERNAL]);
    expect(h.spawn).toHaveBeenCalledTimes(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(runtime.current()).toBe(EXTERNAL);
    // A later need keeps using the user's Ollama; stop() signals nothing more.
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'external', origin: EXTERNAL });
    await runtime.stop();
    expect(h.children[0]!.signals).toEqual(['SIGTERM']);
  });

  it('keeps its own runtime when 11434 answers with an incompatible version later', async () => {
    const h = harness();
    let external: string | null = null;
    const runtime = createEmbeddingRuntime({
      probe: async (origin) => {
        if (origin === EXTERNAL) return external ? { version: external } : null;
        return h.serving.has(origin) ? { version: COMPATIBLE } : null;
      },
      spawn: h.spawn,
      freePort: async () => 50001,
      binaryPath: '/b',
      modelsDir: '/m',
      readyDeadlineMs: 500,
      pollMs: 5,
      baseEnv: {},
    });
    await runtime.ensure();
    external = '0.1.0';
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50001' });
    expect(h.children[0]!.signals).toEqual([]);
  });

  it('clears what an earlier run left (beforeSpawn) before it spawns, and not when the user Ollama answers', async () => {
    const order: string[] = [];
    const h = harness();
    const spawn = vi.fn<SpawnFn>((...args) => {
      order.push('spawn');
      return h.spawn(...args);
    });
    const runtime = createEmbeddingRuntime({
      probe: async (origin) => (h.serving.has(origin) ? { version: COMPATIBLE } : null),
      spawn,
      freePort: async () => 50001,
      binaryPath: '/b',
      modelsDir: '/m',
      readyDeadlineMs: 500,
      pollMs: 5,
      baseEnv: {},
      beforeSpawn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push('reap');
      },
    });
    await runtime.ensure();
    expect(order).toEqual(['reap', 'spawn']);

    const reaps: string[] = [];
    const external = createEmbeddingRuntime({
      probe: async (origin) => (origin === EXTERNAL ? { version: COMPATIBLE } : null),
      spawn: h.spawn,
      freePort: async () => 50002,
      binaryPath: '/b',
      modelsDir: '/m',
      readyDeadlineMs: 500,
      beforeSpawn: async () => void reaps.push('reap'),
    });
    await external.ensure();
    expect(reaps).toEqual([]);
  });

  it('shares one start between concurrent needs', async () => {
    const h = harness();
    const runtime = runtimeFor(h);
    const [a, b] = await Promise.all([runtime.ensure(), runtime.ensure()]);
    expect(a).toEqual(b);
    expect(h.spawn).toHaveBeenCalledTimes(1);
  });

  it('does not probe the standard address when told to use only its own runtime', async () => {
    const h = harness();
    const probe = vi.fn(async (origin: string) => (h.serving.has(origin) ? { version: COMPATIBLE } : null));
    const runtime = createEmbeddingRuntime({
      probe,
      spawn: h.spawn,
      freePort: async () => 50010,
      binaryPath: '/missing/ollama',
      modelsDir: '/m',
      readyDeadlineMs: 200,
      pollMs: 5,
      probeExternal: false,
      baseEnv: {},
    });
    await expect(runtime.ensure()).resolves.toEqual({ owner: 'brief', origin: 'http://127.0.0.1:50010' });
    expect(probe).not.toHaveBeenCalledWith(EXTERNAL);
  });
});
