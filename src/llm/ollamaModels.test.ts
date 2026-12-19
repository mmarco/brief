import { beforeEach, describe, expect, it } from 'vitest';
import {
  cachedOllamaCatalog,
  newestOllamaModel,
  onOllamaDefaultsChange,
  OLLAMA_MIN_VERSION,
  readOllamaCatalog,
  resetOllamaCatalogCache,
} from './ollamaModels.js';
import type { OllamaModel } from '../shared/web/ollama.js';

interface Installed {
  name: string;
  digest: string;
  modified_at: string;
  capabilities: string[] | 'fail';
}

const QWEN: Installed = {
  name: 'qwen3:14b',
  digest: 'd-qwen',
  modified_at: '2026-12-01T10:00:00Z',
  capabilities: ['completion', 'tools', 'thinking'],
};
const GEMMA: Installed = {
  name: 'gemma3:4b',
  digest: 'd-gemma',
  modified_at: '2026-12-05T10:00:00Z',
  capabilities: ['completion', 'vision'],
};
const NOMIC: Installed = {
  name: 'nomic-embed-text:latest',
  digest: 'd-nomic',
  modified_at: '2026-12-09T10:00:00Z',
  capabilities: ['embedding'],
};

/** A stub Ollama at the standard address; `version: null` refuses every connection. */
function fakeOllama(opts: { version: string | null; models: Installed[] }) {
  const calls: string[] = [];
  const transport = (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (opts.version === null) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const reply = (status: number, body: unknown) => {
      const res = new Response(JSON.stringify(body), { status });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    };
    const path = new URL(url).pathname;
    if (path === '/api/version') return reply(200, { version: opts.version });
    if (path === '/api/tags')
      return reply(200, {
        models: opts.models.map((m) => ({ name: m.name, model: m.name, digest: m.digest, modified_at: m.modified_at })),
      });
    if (path === '/api/show') {
      const asked = (JSON.parse(String(init?.body)) as { model: string }).model;
      const found = opts.models.find((m) => m.name === asked);
      if (!found || found.capabilities === 'fail') return reply(500, { error: 'failed to load model' });
      return reply(200, { capabilities: found.capabilities });
    }
    return reply(404, {});
  }) as unknown as typeof fetch;
  return { transport, calls };
}

const names = (list: readonly OllamaModel[]) => list.map((m) => m.name).sort();

// Value: protects=ask-backends "Ollama status" + "Ollama model lists" (D4, D12); fails_when=an embedding-only model is
// offered, a dead or old Ollama reads as running, one failing /api/show hides every model, or the catalog leaves
// 127.0.0.1:11434; seam=readOllamaCatalog
describe('readOllamaCatalog', () => {
  beforeEach(() => resetOllamaCatalogCache());

  it('lists filter by capability', async () => {
    const { transport, calls } = fakeOllama({ version: '0.13.0', models: [QWEN, GEMMA, NOMIC] });
    const catalog = await readOllamaCatalog({ transport });
    expect(catalog.state).toBe('running');
    expect(catalog.version).toBe('0.13.0');
    expect(catalog.installed).toBe(3);
    expect(names(catalog.ask)).toEqual(['qwen3:14b']);
    expect(names(catalog.matching)).toEqual(['gemma3:4b', 'qwen3:14b']);
    expect(catalog.ask[0]).toEqual({
      name: 'qwen3:14b',
      digest: 'd-qwen',
      modifiedAt: '2026-12-01T10:00:00Z',
      tools: true,
      completion: true,
    });
    // Only the user's Ollama at the standard address, never Brief's embedding runtime.
    expect(calls.every((c) => c.includes('http://127.0.0.1:11434/'))).toBe(true);
  });

  it('not running when /api/version refuses', async () => {
    const { transport } = fakeOllama({ version: null, models: [QWEN] });
    expect(await readOllamaCatalog({ transport })).toEqual({
      state: 'not-running',
      version: null,
      installed: 0,
      ask: [],
      matching: [],
    });
  });

  it('too old below OLLAMA_MIN_VERSION', async () => {
    const { transport, calls } = fakeOllama({ version: '0.7.1', models: [QWEN, GEMMA] });
    const catalog = await readOllamaCatalog({ transport });
    expect(catalog).toMatchObject({ state: 'too-old', version: '0.7.1', ask: [], matching: [] });
    // Nothing more is asked of an Ollama Brief does not support.
    expect(calls.filter((c) => c.includes('/api/show'))).toEqual([]);
    const atMinimum = fakeOllama({ version: OLLAMA_MIN_VERSION, models: [QWEN] });
    resetOllamaCatalogCache();
    expect((await readOllamaCatalog({ transport: atMinimum.transport })).state).toBe('running');
  });

  it('no-model when only embedding models', async () => {
    const { transport } = fakeOllama({ version: '0.13.0', models: [NOMIC] });
    expect(await readOllamaCatalog({ transport })).toEqual({
      state: 'no-model',
      version: '0.13.0',
      installed: 1,
      ask: [],
      matching: [],
    });
  });

  it('one failing /api/show drops only that model', async () => {
    const broken: Installed = { ...QWEN, name: 'llama3.1:8b', digest: 'd-llama', capabilities: 'fail' };
    const { transport } = fakeOllama({ version: '0.13.0', models: [QWEN, GEMMA, broken] });
    const catalog = await readOllamaCatalog({ transport });
    expect(catalog.state).toBe('running');
    expect(catalog.installed).toBe(3);
    expect(names(catalog.ask)).toEqual(['qwen3:14b']);
    expect(names(catalog.matching)).toEqual(['gemma3:4b', 'qwen3:14b']);
  });

  it('caches capabilities by name and digest, and keeps the last catalog for synchronous reads', async () => {
    expect(cachedOllamaCatalog()).toBeNull();
    const first = fakeOllama({ version: '0.13.0', models: [QWEN, GEMMA] });
    await readOllamaCatalog({ transport: first.transport });
    expect(cachedOllamaCatalog()?.state).toBe('running');
    // Without refresh the last catalog answers; with refresh only a changed digest is shown again.
    const unchanged = fakeOllama({ version: '0.13.0', models: [QWEN, { ...GEMMA, digest: 'd-gemma-2' }] });
    await readOllamaCatalog({ transport: unchanged.transport });
    expect(unchanged.calls).toEqual([]);
    await readOllamaCatalog({ transport: unchanged.transport, refresh: true });
    expect(unchanged.calls.filter((c) => c.includes('/api/show'))).toHaveLength(1);
  });
});

// Value: protects=the cached Ollama defaults (D4): a pulled model or a stopped Ollama reaches matching without a
// restart; fails_when=matching keeps waiting on a stale default; seam=onOllamaDefaultsChange
describe('onOllamaDefaultsChange', () => {
  beforeEach(() => resetOllamaCatalogCache());
  it('fires when the state or a newest model changes, and not on an unchanged read', async () => {
    let fired = 0;
    onOllamaDefaultsChange(() => fired++);
    await readOllamaCatalog({ transport: fakeOllama({ version: '0.13.0', models: [QWEN] }).transport });
    expect(fired).toBe(1);
    await readOllamaCatalog({ transport: fakeOllama({ version: '0.13.0', models: [QWEN] }).transport, refresh: true });
    expect(fired).toBe(1);
    const pulled = { ...GEMMA, modified_at: '2026-12-10T10:00:00Z' };
    await readOllamaCatalog({
      transport: fakeOllama({ version: '0.13.0', models: [QWEN, pulled] }).transport,
      refresh: true,
    });
    expect(fired).toBe(2);
    await readOllamaCatalog({ transport: fakeOllama({ version: null, models: [] }).transport, refresh: true });
    expect(fired).toBe(3);
  });
});

describe('newestOllamaModel', () => {
  const model = (name: string, modifiedAt: string): OllamaModel => ({
    name,
    digest: `d-${name}`,
    modifiedAt,
    tools: true,
    completion: true,
  });
  it('newest by modifiedAt', () => {
    expect(newestOllamaModel([])).toBeNull();
    expect(
      newestOllamaModel([
        model('a', '2026-12-01T10:00:00Z'),
        model('b', '2026-12-05T10:00:00+01:00'),
        model('c', '2026-11-30T10:00:00Z'),
      ]),
    ).toBe('b');
  });
});
