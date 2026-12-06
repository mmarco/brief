/**
 * The Brief-managed local model (self-contained-mac-install 5.1, 5.2): download with Range resume and sha256 checks
 * against a loopback fixture server, the found-file path and its hash cache, and the llama-server lifecycle with a fake
 * spawn and probe. Nothing here reaches Hugging Face or starts a real llama-server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import {
  createLocalAskModel,
  isAllowedModelUrl,
  minimalServerEnv,
  DISK_FULL_TEXT,
  fileWriter,
  llamaServerPathFor,
  type LocalAskModelDeps,
  type LocalServerChild,
} from './localAskModel';
import { hashFileInWorker } from './localAskModelHash';
import { BONSAI_MODEL, type LocalModelRecipe } from '../shared/web/localAskModels';

const BODY = randomBytes(300 * 1024);
const SHA = createHash('sha256').update(BODY).digest('hex');

interface FixtureServer {
  url: string;
  requests: IncomingMessage['headers'][];
  /** The next response closes its socket after this many body bytes. */
  cutNextAt: number | null;
  /** Every response redirects here instead. */
  redirectTo: string | null;
  close: () => Promise<void>;
}

async function startServer(): Promise<FixtureServer> {
  const fixture: FixtureServer = {
    url: '',
    requests: [],
    cutNextAt: null,
    redirectTo: null,
    close: async () => undefined,
  };
  const server: Server = createServer((req, res) => {
    fixture.requests.push(req.headers);
    if (fixture.redirectTo !== null) {
      res.writeHead(302, { location: fixture.redirectTo });
      res.end();
      return;
    }
    const range = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    const slice = BODY.subarray(start);
    res.writeHead(range ? 206 : 200, {
      'content-length': String(slice.length),
      ...(range ? { 'content-range': `bytes ${start}-${BODY.length - 1}/${BODY.length}` } : {}),
    });
    const cut = fixture.cutNextAt;
    fixture.cutNextAt = null;
    if (cut === null) {
      res.end(slice);
      return;
    }
    res.write(slice.subarray(0, cut), () => setTimeout(() => res.socket?.destroy(), 20));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  fixture.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/model.gguf`;
  fixture.close = () => new Promise<void>((resolve) => server.close(() => resolve()));
  return fixture;
}

let dir: string;
let home: string;
let server: FixtureServer;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'brief-local-model-'));
  home = join(dir, 'home');
  mkdirSync(home);
  server = await startServer();
});
afterEach(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

function recipe(overrides: Partial<LocalModelRecipe> = {}): LocalModelRecipe {
  return {
    name: 'Fixture model',
    fileName: 'fixture.gguf',
    url: server.url,
    sha256: SHA,
    bytes: BODY.length,
    documentedPath: '~/Models/Fixture/fixture.gguf',
    ...overrides,
  };
}

type Health = 'ready' | 'loading' | 'not-running';

/** A fake llama-server child: the test decides when it exits and what it prints. */
class FakeChild extends EventEmitter implements LocalServerChild {
  readonly stderr = new PassThrough();
  readonly stdout = new PassThrough();
  killed: NodeJS.Signals[] = [];
  pid = 4242;
  kill(signal: NodeJS.Signals = 'SIGTERM'): boolean {
    this.killed.push(signal);
    setTimeout(() => this.emit('exit', null, signal), 1);
    return true;
  }
  crash(stderr = ''): void {
    if (stderr) this.stderr.write(stderr);
    setTimeout(() => this.emit('exit', 1, null), 1);
  }
}

interface Harness {
  deps: LocalAskModelDeps;
  spawned: { file: string; args: string[]; env: NodeJS.ProcessEnv; child: FakeChild }[];
  health: Map<string, Health[]>;
  hashes: string[];
  ports: number[];
}

function harness(overrides: Partial<LocalAskModelDeps> = {}): Harness {
  const spawned: Harness['spawned'] = [];
  const health = new Map<string, Health[]>();
  const hashes: string[] = [];
  const ports = [41001, 41002, 41003];
  const deps: LocalAskModelDeps = {
    platform: 'darwin',
    recipe: recipe(),
    modelDir: join(dir, 'userData', 'models', 'bonsai'),
    homeDir: home,
    binaryPath: '/app/Resources/llama-prism/llama-server',
    externalUrl: () => 'http://127.0.0.1:8080',
    selected: () => false,
    allowLoopbackDownload: true,
    probe: async (url) => {
      const queue = health.get(url);
      if (!queue || queue.length === 0) return 'not-running';
      return queue.length > 1 ? queue.shift()! : queue[0]!;
    },
    spawn: (file, args, opts) => {
      const child = new FakeChild();
      spawned.push({ file, args: [...args], env: opts.env, child });
      return child;
    },
    freePort: async () => ports.shift() ?? 49999,
    freeBytes: async () => Number.MAX_SAFE_INTEGER,
    openWriter: fileWriter,
    hashFile: async (path, onProgress) => {
      hashes.push(path);
      return hashFileInWorker(path, onProgress);
    },
    env: () => ({
      PATH: '/usr/bin:/bin',
      HOME: home,
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      LLMAPI_API_KEY: 'lk-secret',
      BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:8080',
      OPENAI_API_KEY: 'x',
    }),
    readyDeadlineMs: 2_000,
    pollMs: 2,
    ...overrides,
  };
  return { deps, spawned, health, hashes, ports };
}

const modelFile = (h: Harness): string => join(h.deps.modelDir, h.deps.recipe.fileName);

describe('hashFileInWorker', () => {
  it('returns the sha256 of the file, computed off the main thread', async () => {
    const path = join(dir, 'blob');
    writeFileSync(path, BODY);
    const progress: number[] = [];
    expect(await hashFileInWorker(path, (done) => progress.push(done))).toBe(SHA);
    expect(progress.at(-1)).toBe(BODY.length);
  });
});

describe('the pinned recipe', () => {
  it('is the Hugging Face PQ2_0 file with its full sha256 and size', () => {
    expect(BONSAI_MODEL.sha256).toMatch(/^3907dc16[0-9a-f]{56}$/);
    expect(BONSAI_MODEL.sha256.endsWith('2ec1')).toBe(true);
    expect(BONSAI_MODEL.bytes).toBe(7_206_168_928);
    expect(BONSAI_MODEL.url).toBe(
      'https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf/resolve/main/Ternary-Bonsai-2-27B-PQ2_0.gguf',
    );
    expect(isAllowedModelUrl(BONSAI_MODEL.url)).toBe(true);
  });
});

// Value: protects=ask-backends "Brief manages the local model" (downloads come from Hugging Face only); fails_when=a
// redirect to another host, plain http or a look-alike host is accepted; seam=isAllowedModelUrl
describe('isAllowedModelUrl', () => {
  it('accepts https huggingface.co and *.hf.co', () => {
    expect(isAllowedModelUrl('https://huggingface.co/x')).toBe(true);
    expect(isAllowedModelUrl('https://us.aws.cdn.hf.co/xet-bridge-us/abc')).toBe(true);
    expect(isAllowedModelUrl('https://cas-bridge.xethub.hf.co/x')).toBe(true);
    expect(isAllowedModelUrl('http://huggingface.co/x')).toBe(false);
    expect(isAllowedModelUrl('https://huggingface.co.evil.example/x')).toBe(false);
    expect(isAllowedModelUrl('https://evilhf.co/x')).toBe(false);
    expect(isAllowedModelUrl('https://hf.co.example/x')).toBe(false);
    expect(isAllowedModelUrl('http://127.0.0.1:9/x')).toBe(false);
    expect(isAllowedModelUrl('http://127.0.0.1:9/x', { allowLoopback: true })).toBe(true);
    expect(isAllowedModelUrl('not a url')).toBe(false);
  });

  it('accepts https *.huggingface.co (its LFS and CDN hosts) and still refuses look-alikes and plain http', () => {
    expect(isAllowedModelUrl('https://cdn-lfs.huggingface.co/repos/ab/cd/file')).toBe(true);
    expect(isAllowedModelUrl('https://cdn-lfs-us-1.huggingface.co/x')).toBe(true);
    expect(isAllowedModelUrl('http://cdn-lfs.huggingface.co/x')).toBe(false);
    expect(isAllowedModelUrl('https://evilhuggingface.co/x')).toBe(false);
    expect(isAllowedModelUrl('https://cdn-lfs.huggingface.co.evil.example/x')).toBe(false);
    expect(isAllowedModelUrl('https://user:pw@cdn-lfs.huggingface.co/x')).toBe(false);
  });
});

describe('download', () => {
  it('resumes an interrupted download with Range from the partial size, then verifies and renames it', async () => {
    const h = harness();
    const model = createLocalAskModel(h.deps);
    server.cutNextAt = 100 * 1024;
    await model.download();
    const partial = `${modelFile(h)}.partial`;
    expect(existsSync(partial)).toBe(true);
    const kept = statSync(partial).size;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(BODY.length);
    expect(model.status()).toMatchObject({ state: 'not-downloaded', progress: { done: kept, total: BODY.length } });
    expect(model.status().error).not.toBeNull();

    await model.download();
    expect(server.requests).toHaveLength(2);
    expect(server.requests[0]!.range).toBeUndefined();
    expect(server.requests[1]!.range).toBe(`bytes=${kept}-`);
    expect(readFileSync(modelFile(h)).equals(BODY)).toBe(true);
    expect(existsSync(partial)).toBe(false);
    expect(model.status()).toMatchObject({ state: 'not-running', managed: true, error: null });
  });

  it('a hash mismatch gives verify-failed, keeps no file, and the next download starts from 0', async () => {
    const h = harness({ recipe: recipe({ sha256: 'f'.repeat(64) }) });
    const model = createLocalAskModel(h.deps);
    await model.download();
    expect(model.status().state).toBe('verify-failed');
    expect(model.status().error).toMatch(/didn't match/);
    expect(existsSync(modelFile(h))).toBe(false);
    expect(existsSync(`${modelFile(h)}.partial`)).toBe(false);
    await model.download();
    expect(server.requests[1]!.range).toBeUndefined();
    expect(h.spawned).toHaveLength(0);
  });

  it('refuses a redirect to a host that is not huggingface.co or *.hf.co', async () => {
    const h = harness();
    const fetchImpl = vi.fn(fetch);
    const model = createLocalAskModel({ ...h.deps, fetchImpl });
    server.redirectTo = 'https://downloads.example.com/model.gguf';
    await model.download();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(server.requests).toHaveLength(1);
    expect(model.status()).toMatchObject({ state: 'not-downloaded' });
    expect(model.status().error).toMatch(/Hugging Face/);
    expect(existsSync(modelFile(h))).toBe(false);
  });

  it('refuses before any request when free space is below what is left to download', async () => {
    const h = harness();
    mkdirSync(h.deps.modelDir, { recursive: true });
    writeFileSync(`${modelFile(h)}.partial`, BODY.subarray(0, 1000));
    const model = createLocalAskModel({ ...h.deps, freeBytes: async () => BODY.length - 1000 - 1 });
    await model.download();
    expect(server.requests).toHaveLength(0);
    expect(model.status().error).toMatch(/Not enough disk space/);
    expect(existsSync(`${modelFile(h)}.partial`)).toBe(true);
    // Exactly enough for the rest is enough.
    const enough = createLocalAskModel({ ...h.deps, freeBytes: async () => BODY.length - 1000 });
    await enough.download();
    expect(server.requests[0]!.range).toBe('bytes=1000-');
    expect(enough.status().state).toBe('not-running');
  });

  it('an ENOSPC mid-write keeps the .partial and says the disk is full; Retry resumes', async () => {
    const h = harness();
    let written = 0;
    const full = createLocalAskModel({
      ...h.deps,
      openWriter: async (path, append) => {
        const real = await h.deps.openWriter!(path, append);
        return {
          // The disk fills at 50 KB: what fits is written, then the write fails as the kernel reports it.
          write: async (chunk) => {
            const room = 50 * 1024 - written;
            if (chunk.length > room) {
              await real.write(chunk.subarray(0, room));
              written += room;
              throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
            }
            written += chunk.length;
            await real.write(chunk);
          },
          close: () => real.close(),
        };
      },
    });
    await full.download();
    const partial = `${modelFile(h)}.partial`;
    expect(full.status().error).toBe(DISK_FULL_TEXT);
    expect(full.status().error).toMatch(/^Not enough disk space/);
    expect(full.status().state).toBe('not-downloaded');
    const kept = statSync(partial).size;
    expect(kept).toBe(50 * 1024);

    const retry = createLocalAskModel(h.deps);
    await retry.download();
    expect(server.requests.at(-1)!.range).toBe(`bytes=${kept}-`);
    expect(readFileSync(modelFile(h)).equals(BODY)).toBe(true);
  });

  it('Cancel stops the download and keeps the partial file', async () => {
    const h = harness();
    const model = createLocalAskModel(h.deps);
    server.cutNextAt = 10 * 1024; // the server stalls after this (the socket closes 20 ms later)
    const running = model.download();
    model.cancel();
    await running;
    expect(model.status()).toMatchObject({ state: 'not-downloaded', error: null });
    expect(existsSync(modelFile(h))).toBe(false);
  });
});

describe('a found model file', () => {
  it('is offered at the documented path, used in place after one hash, and the cached hash is not recomputed', async () => {
    const h = harness();
    const found = join(home, 'Models', 'Fixture', 'fixture.gguf');
    mkdirSync(join(home, 'Models', 'Fixture'), { recursive: true });
    writeFileSync(found, BODY);
    const model = createLocalAskModel(h.deps);
    expect((await model.refresh()).foundPath).toBe(found);
    expect(model.status().state).toBe('not-downloaded');
    await model.useFound();
    expect(h.hashes).toEqual([found]);
    expect(model.status()).toMatchObject({ state: 'not-running', managed: true });
    expect(existsSync(modelFile(h))).toBe(false);

    // A relaunch: the (path, size, mtime) cache answers; nothing is hashed again, and Start uses the file in place.
    const again = harness({ selected: () => true });
    again.deps.modelDir = h.deps.modelDir;
    const relaunched = createLocalAskModel({ ...again.deps, hashFile: h.deps.hashFile });
    await relaunched.refresh();
    expect(relaunched.status().state).toBe('not-running');
    again.health.set('http://127.0.0.1:41001', ['ready']);
    await relaunched.start();
    expect(h.hashes).toEqual([found]);
    expect(again.spawned[0]!.args.slice(0, 2)).toEqual(['-m', found]);
  });

  it('a found file that does not match is refused and not offered again', async () => {
    const h = harness();
    const found = join(home, 'Models', 'Fixture', 'fixture.gguf');
    mkdirSync(join(home, 'Models', 'Fixture'), { recursive: true });
    writeFileSync(found, randomBytes(BODY.length));
    const model = createLocalAskModel({ ...h.deps, selected: () => true });
    await model.useFound();
    expect(model.status().state).toBe('verify-failed');
    expect(model.status().error).toMatch(/didn't match/);
    expect((await model.refresh()).foundPath).toBeNull();
    await model.start();
    expect(h.spawned).toHaveLength(0);
    expect(existsSync(found)).toBe(true);
  });
});

/** A verified downloaded model, as a finished download leaves it. */
async function withVerifiedModel(h: Harness): Promise<void> {
  const seed = createLocalAskModel({ ...h.deps, selected: () => false });
  await seed.download();
  expect(seed.status().state).toBe('not-running');
  h.hashes.length = 0;
}

describe('the llama-server lifecycle', () => {
  it('an external server answering at the configured address is used: no spawn, no download offer', async () => {
    const h = harness({ selected: () => true });
    h.health.set('http://127.0.0.1:8080', ['ready']);
    const model = createLocalAskModel(h.deps);
    expect(await model.refresh()).toMatchObject({ state: 'external', managed: false });
    await model.start();
    await model.download();
    expect(h.spawned).toHaveLength(0);
    expect(server.requests).toHaveLength(0);
    expect(model.baseUrl()).toBe('http://127.0.0.1:8080');
    await model.stop();
    expect(model.status().state).toBe('external');
  });

  it('an external server still loading is reported as loading and not managed', async () => {
    const h = harness();
    h.health.set('http://127.0.0.1:8080', ['loading']);
    const model = createLocalAskModel(h.deps);
    expect(await model.refresh()).toMatchObject({ state: 'loading', managed: false });
  });

  it('with Bonsai selected and a verified model, spawns llama-server on loopback with a minimal environment', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41001', ['not-running', 'loading', 'loading', 'ready']);
    const model = createLocalAskModel(h.deps);
    const seen = new Set<string>();
    const watch = setInterval(() => seen.add(model.status().state), 1);
    await model.start();
    clearInterval(watch);
    expect(h.spawned).toHaveLength(1);
    const { file, args, env } = h.spawned[0]!;
    expect(file).toBe('/app/Resources/llama-prism/llama-server');
    expect(args).toEqual([
      '-m',
      modelFile(h),
      '-ngl',
      '99',
      '-fa',
      'on',
      '-c',
      '65536',
      '--jinja',
      '--host',
      '127.0.0.1',
      '--port',
      '41001',
    ]);
    expect(Object.keys(env).filter((k) => /_API_KEY$|^BRIEF_/.test(k))).toEqual([]);
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(seen.has('starting')).toBe(true);
    expect(seen.has('loading')).toBe(true);
    expect(model.status()).toMatchObject({ state: 'ready', managed: true });
    expect(model.baseUrl()).toBe('http://127.0.0.1:41001');
    expect(h.hashes).toEqual([]);
  });

  it('a port taken between choosing and binding retries once on a new port', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41002', ['ready']);
    const model = createLocalAskModel({
      ...h.deps,
      spawn: (file, args, opts) => {
        const child = h.deps.spawn(file, args, opts) as FakeChild;
        if (h.spawned.length === 1) child.crash("couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 41001");
        return child;
      },
    });
    await model.start();
    expect(h.spawned.map((s) => s.args.at(-1))).toEqual(['41001', '41002']);
    expect(model.status().state).toBe('ready');
  });

  it('a second bind failure gives up: not-running, no third spawn', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    const model = createLocalAskModel({
      ...h.deps,
      spawn: (file, args, opts) => {
        const child = h.deps.spawn(file, args, opts) as FakeChild;
        child.crash('error: address already in use');
        return child;
      },
    });
    await model.start();
    expect(h.spawned).toHaveLength(2);
    expect(model.status().state).toBe('not-running');
    expect(model.status().error).not.toBeNull();
  });

  it('no readiness by the deadline kills its child and reports not-running', async () => {
    const h = harness({ selected: () => true, readyDeadlineMs: 30 });
    await withVerifiedModel(h);
    const model = createLocalAskModel(h.deps);
    await model.start();
    expect(h.spawned[0]!.child.killed).toContain('SIGTERM');
    expect(model.status().state).toBe('not-running');
    expect(model.baseUrl()).toBeNull();
  });

  it('a crash gives not-running with no respawn until start()', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41001', ['ready']);
    h.health.set('http://127.0.0.1:41002', ['ready']);
    const model = createLocalAskModel(h.deps);
    await model.start();
    h.spawned[0]!.child.crash();
    await vi.waitFor(() => expect(model.status().state).toBe('not-running'));
    expect(model.status().error).toMatch(/stopped unexpectedly/);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await model.refresh();
    expect(h.spawned).toHaveLength(1);
    expect(model.baseUrl()).toBeNull();
    await model.start();
    expect(h.spawned).toHaveLength(2);
    expect(model.status().state).toBe('ready');
  });

  it('stop() ends only its own child; the state is not-running and nothing restarts', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41001', ['ready']);
    const model = createLocalAskModel(h.deps);
    await model.start();
    await model.stop();
    expect(h.spawned[0]!.child.killed).toEqual(['SIGTERM']);
    expect(model.status().state).toBe('not-running');
    expect(model.baseUrl()).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.spawned).toHaveLength(1);
  });

  // Value: protects=ask-backends "Brief manages the local model" (stops the server on backend change or quit);
  // fails_when=a stop that arrives during the model hash or between port attempts still lets llama-server launch, or
  // stop() resolves while a start can still spawn; seam=createLocalAskModel start/stop
  it('a stop during the model hash aborts the hash at once: nothing launches and the file is kept', async () => {
    const h = harness({ selected: () => true });
    mkdirSync(h.deps.modelDir, { recursive: true });
    writeFileSync(modelFile(h), BODY);
    h.health.set('http://127.0.0.1:41001', ['ready']);
    let hashing: () => void = () => undefined;
    const hashStarted = new Promise<void>((resolve) => (hashing = resolve));
    let hashSignal: AbortSignal | undefined;
    const model = createLocalAskModel({
      ...h.deps,
      hashFile: (_path, _onProgress, signal) => {
        hashSignal = signal;
        hashing();
        // Never digests: only the abort ends it, as quitting must not wait out a 7 GB hash.
        return new Promise<string>((_resolve, reject) =>
          signal?.addEventListener('abort', () => reject(new Error('hash-aborted'))),
        );
      },
    });
    const started = model.start();
    await hashStarted;
    await model.stop();
    await started;
    expect(hashSignal?.aborted).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.spawned).toHaveLength(0);
    expect(existsSync(modelFile(h))).toBe(true);
    expect(model.status().state).toBe('not-running');
    expect(model.status().error).toBeNull();
    expect(model.baseUrl()).toBeNull();
  });

  it('a stop between the two port attempts means no second launch', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41002', ['ready']);
    let secondPort: () => void = () => undefined;
    const atSecondPort = new Promise<void>((resolve) => (secondPort = resolve));
    let releasePort: (port: number) => void = () => undefined;
    let portCalls = 0;
    const model = createLocalAskModel({
      ...h.deps,
      freePort: () => {
        portCalls++;
        if (portCalls === 1) return Promise.resolve(41001);
        secondPort();
        return new Promise<number>((resolve) => (releasePort = resolve));
      },
      spawn: (file, args, opts) => {
        const child = h.deps.spawn(file, args, opts) as FakeChild;
        if (h.spawned.length === 1) child.crash("couldn't bind HTTP server socket, hostname: 127.0.0.1, port: 41001");
        return child;
      },
    });
    const started = model.start();
    await atSecondPort;
    const stopping = model.stop();
    releasePort(41002);
    await stopping;
    await started;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.spawned).toHaveLength(1);
    expect(model.status().state).toBe('not-running');
    expect(model.baseUrl()).toBeNull();
  });

  it('quit during start: stop() resolves only once the start has settled, with no child alive', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41001', ['loading']);
    let releasePort: (port: number) => void = () => undefined;
    const model = createLocalAskModel({
      ...h.deps,
      freePort: () => new Promise<number>((resolve) => (releasePort = resolve)),
    });
    let startSettled = false;
    const started = model.start().then(() => (startSettled = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    const stopping = model.stop();
    setTimeout(() => releasePort(41001), 5);
    await stopping;
    expect(startSettled).toBe(true);
    const alive = h.spawned.filter((s) => s.child.killed.length === 0);
    expect(alive).toEqual([]);
    await started;

    // A start already spawned and loading is also ended before stop() resolves.
    const h2 = harness({ selected: () => true });
    await withVerifiedModel(h2);
    h2.health.set('http://127.0.0.1:41001', ['loading']);
    const model2 = createLocalAskModel(h2.deps);
    let settled2 = false;
    const started2 = model2.start().then(() => (settled2 = true));
    await vi.waitFor(() => expect(h2.spawned).toHaveLength(1));
    await model2.stop();
    expect(settled2).toBe(true);
    expect(h2.spawned[0]!.child.killed).toEqual(['SIGTERM']);
    await started2;
    expect(model2.status().state).toBe('not-running');
  });

  it('clears what an earlier run left (beforeSpawn) before it spawns llama-server', async () => {
    const h = harness({ selected: () => true });
    await withVerifiedModel(h);
    h.health.set('http://127.0.0.1:41001', ['ready']);
    const order: string[] = [];
    const model = createLocalAskModel({
      ...h.deps,
      beforeSpawn: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        order.push(`reap:${h.spawned.length}`);
      },
    });
    await model.start();
    expect(order).toEqual(['reap:0']);
    expect(h.spawned).toHaveLength(1);
  });

  it('never loads a downloaded file whose hash is not cached without verifying it first', async () => {
    const h = harness({ selected: () => true, recipe: recipe({ sha256: 'e'.repeat(64) }) });
    mkdirSync(h.deps.modelDir, { recursive: true });
    writeFileSync(modelFile(h), BODY);
    const model = createLocalAskModel(h.deps);
    await model.start();
    expect(h.hashes).toEqual([modelFile(h)]);
    expect(model.status().state).toBe('verify-failed');
    expect(h.spawned).toHaveLength(0);
  });

  it('a finished download starts the server when Bonsai is selected', async () => {
    const h = harness({ selected: () => true });
    h.health.set('http://127.0.0.1:41001', ['ready']);
    const model = createLocalAskModel(h.deps);
    await model.download();
    expect(h.spawned).toHaveLength(1);
    expect(model.status().state).toBe('ready');
  });

  it('Windows keeps today: no download, no spawn, status from the health check alone', async () => {
    const h = harness({ platform: 'win32', selected: () => true });
    const model = createLocalAskModel(h.deps);
    expect(await model.refresh()).toMatchObject({ state: 'not-running', managed: false, foundPath: null });
    await model.download();
    await model.start();
    await model.useFound();
    expect(server.requests).toHaveLength(0);
    expect(h.spawned).toHaveLength(0);
    h.health.set('http://127.0.0.1:8080', ['ready']);
    expect((await model.refresh()).state).toBe('external');
  });
});

describe('a server the user configured', () => {
  // Value: protects=ask-backends "Brief manages the local model" (a server Brief did not start is never replaced);
  // fails_when=BRIEF_LLM_LLAMACPP_URL names the user's own server and Brief offers a download or spawns its own while
  // that server is down; seam=createLocalAskModel userManaged
  it('only reads its health: not-running while it is down, no download offered, nothing spawned', async () => {
    const h = harness({ selected: () => true, userManaged: true });
    await withVerifiedModel({ ...h, deps: { ...h.deps, userManaged: false } });
    const model = createLocalAskModel(h.deps);
    expect((await model.refresh()).state).toBe('not-running');
    expect(model.status().foundPath).toBeNull();
    await model.start();
    expect(h.spawned).toHaveLength(0);
    expect(model.baseUrl()).toBeNull();
    h.health.set('http://127.0.0.1:8080', ['ready']);
    expect((await model.refresh()).state).toBe('external');
    expect(model.status().managed).toBe(false);
  });
});

describe('minimalServerEnv', () => {
  it('keeps only the process basics', () => {
    expect(
      minimalServerEnv({ PATH: '/bin', HOME: '/h', TMPDIR: '/t', LANG: 'en', ANTHROPIC_API_KEY: 'k', BRIEF_X: '1' }),
    ).toEqual({ PATH: '/bin', HOME: '/h', TMPDIR: '/t', LANG: 'en' });
  });
});

// Value: protects=mac-packaged-app (the bundled helper): packaged builds run <resourcesPath>/llama-prism/llama-server,
// dev builds the checkout's copy, and Windows bundles none; fails_when=a packaged build reads the checkout or app.isPackaged
// picks the branch; seam=llamaServerPathFor
describe('llamaServerPathFor', () => {
  it('resolves the bundled helper like the other helpers', () => {
    const facts = {
      devBuild: false,
      projectDir: '/src/brief',
      resourcesPath: '/Applications/Brief.app/Contents/Resources',
    };
    expect(llamaServerPathFor({ ...facts, platform: 'darwin' })).toBe(
      join(facts.resourcesPath, 'llama-prism', 'llama-server'),
    );
    expect(llamaServerPathFor({ ...facts, devBuild: true, platform: 'darwin' })).toBe(
      join(facts.projectDir, 'resources', 'llama-prism', 'llama-server'),
    );
    expect(llamaServerPathFor({ ...facts, platform: 'win32' })).toBeNull();
  });
});
