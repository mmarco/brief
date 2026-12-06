import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EMBEDDING_MODELS, type EmbeddingModelId } from '../shared/web/embeddingModels';
import { EmbeddingOversizedInput, EmbeddingUnavailable, LocalEmbedding } from './localEmbedding';
import { OLLAMA_ORIGIN, setOllamaOrigin } from './localOllama';

function fakeResponse(data: unknown, url: string, status = 200): Response {
  const response = new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  Object.defineProperty(response, 'url', { value: url });
  return response;
}
function fakeTransport(
  id: EmbeddingModelId,
  options: { digest?: string; badVector?: boolean; redirect?: boolean; failEmbed?: boolean } = {},
) {
  const recipe = EMBEDDING_MODELS[id],
    calls: { url: string; body: unknown; redirect: RequestInit['redirect'] }[] = [];
  const transport = (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = String(input),
      body = init?.body ? (JSON.parse(String(init.body)) as unknown) : null;
    calls.push({ url, body, redirect: init?.redirect });
    const returnedUrl = options.redirect ? 'https://remote.test/embed' : url;
    if (url.endsWith('/api/version')) return fakeResponse({ version: '0.23.2' }, returnedUrl);
    if (url.endsWith('/api/tags'))
      return fakeResponse(
        { models: [{ name: recipe.tag, digest: options.digest ?? recipe.manifestSha256 }] },
        returnedUrl,
      );
    if (url.endsWith('/api/show'))
      return fakeResponse(
        {
          details: { family: recipe.architecture, quantization_level: recipe.quantization },
          template: recipe.template,
          model_info: {
            'general.architecture': recipe.architecture,
            [`${recipe.architecture}.embedding_length`]: recipe.dimensions,
            [`${recipe.architecture}.context_length`]: 2048,
          },
        },
        returnedUrl,
      );
    if (options.failEmbed)
      return fakeResponse({ error: 'the input length exceeds the context length' }, returnedUrl, 400);
    const inputs = (body as { input: string[] }).input;
    return fakeResponse(
      {
        embeddings: inputs.map(() =>
          Array.from({ length: options.badVector ? 2 : recipe.dimensions }, (_, i) => (i === 0 ? 3 : 0)),
        ),
      },
      returnedUrl,
    );
  }) as typeof fetch;
  return { transport, calls };
}
describe('local embedding adapter', () => {
  beforeEach(() => setOllamaOrigin(OLLAMA_ORIGIN));
  afterEach(() => setOllamaOrigin(null));
  for (const id of ['nomic-embed-text-v1.5'] as const) {
    it(`verifies and embeds ${id} only through loopback`, async () => {
      const { transport, calls } = fakeTransport(id),
        adapter = new LocalEmbedding({ transport });
      const vectors = await adapter.embed(id, ['search_query: literal'], 'query');
      expect(vectors).toHaveLength(1);
      expect(vectors[0]).toHaveLength(EMBEDDING_MODELS[id].dimensions);
      expect(vectors[0]![0]).toBe(1);
      expect(calls.every((call) => call.url.startsWith('http://127.0.0.1:11434/'))).toBe(true);
      expect(calls.every((call) => call.redirect === 'error')).toBe(true);
      expect(calls.find((call) => call.url.endsWith('/api/embed'))?.body).toMatchObject({
        model: EMBEDDING_MODELS[id].tag,
        truncate: false,
      });
      await adapter.embed(id, ['long'], 'document', undefined, { truncate: true });
      expect(calls.filter((call) => call.url.endsWith('/api/embed')).at(-1)?.body).toMatchObject({ truncate: true });
      const input = (calls.find((call) => call.url.endsWith('/api/embed'))?.body as { input: string[] }).input[0];
      expect(input).toContain('search_query: literal');
    });
  }
  it('rejects identity drift, redirects, malformed output and oversized input', async () => {
    const id = 'nomic-embed-text-v1.5';
    await expect(
      new LocalEmbedding({ transport: fakeTransport(id, { digest: 'b'.repeat(64) }).transport }).verify(id),
    ).rejects.toThrow('identity-changed');
    await expect(
      new LocalEmbedding({ transport: fakeTransport(id, { redirect: true }).transport }).verify(id),
    ).rejects.toThrow('redirect');
    await expect(
      new LocalEmbedding({ transport: fakeTransport(id, { badVector: true }).transport }).embed(id, ['x'], 'document'),
    ).rejects.toThrow('invalid-vector');
    await expect(
      new LocalEmbedding({ transport: fakeTransport(id, { failEmbed: true }).transport }).embed(id, ['x'], 'document'),
    ).rejects.toBeInstanceOf(EmbeddingOversizedInput);
  });
  it('does not send a pre-aborted request', async () => {
    const id = 'nomic-embed-text-v1.5',
      fake = fakeTransport(id),
      signal = new AbortController();
    signal.abort('cancelled');
    await expect(
      new LocalEmbedding({ transport: fake.transport }).embed(id, ['x'], 'query', signal.signal),
    ).rejects.toBeDefined();
    expect(fake.calls).toHaveLength(0);
  });
  it('classifies unreachable local service as unavailable', async () => {
    const id = 'nomic-embed-text-v1.5',
      transport = (async () => {
        throw Error('offline');
      }) as typeof fetch;
    await expect(new LocalEmbedding({ transport }).verify(id)).rejects.toBeInstanceOf(EmbeddingUnavailable);
  });
  it('never sends any privacy context to a remote inference endpoint', async () => {
    const id = 'nomic-embed-text-v1.5',
      fake = fakeTransport(id);
    for (const context of ['personal', 'work', 'ambiguous']) {
      await new LocalEmbedding({ transport: fake.transport }).embed(id, [`${context} synthetic record`], 'document');
    }
    expect(fake.calls.filter((call) => call.url.endsWith('/api/embed'))).toHaveLength(3);
    expect(fake.calls.every((call) => new URL(call.url).hostname === '127.0.0.1')).toBe(true);
  });
  it('rejects a digest that changes after inference', async () => {
    const id = 'nomic-embed-text-v1.5',
      fake = fakeTransport(id),
      original = fake.transport;
    let tags = 0;
    const transport = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).endsWith('/api/tags') && ++tags === 2)
        return fakeResponse({ models: [{ name: EMBEDDING_MODELS[id].tag, digest: 'b'.repeat(64) }] }, String(input));
      return original(input, init);
    }) as typeof fetch;
    await expect(new LocalEmbedding({ transport }).embed(id, ['synthetic'], 'document')).rejects.toThrow(
      'identity-changed',
    );
  });
  it('asks the runtime for its origin on first need and talks only to that runtime (D4)', async () => {
    const id = 'nomic-embed-text-v1.5',
      fake = fakeTransport(id);
    let ensured = 0;
    const adapter = new LocalEmbedding({
      transport: fake.transport,
      origin: async () => {
        ensured++;
        return 'http://127.0.0.1:50001';
      },
    });
    await adapter.embed(id, ['synthetic'], 'query');
    expect(ensured).toBeGreaterThan(0);
    expect(fake.calls.length).toBeGreaterThan(0);
    expect(fake.calls.every((call) => call.url.startsWith('http://127.0.0.1:50001/'))).toBe(true);
  });
  it('reports a runtime that could not start as runtime-start-failed, calling nothing', async () => {
    const id = 'nomic-embed-text-v1.5',
      fake = fakeTransport(id);
    const adapter = new LocalEmbedding({
      transport: fake.transport,
      origin: async () => {
        throw new Error('runtime-start-failed');
      },
    });
    const failure = adapter.verify(id);
    await expect(failure).rejects.toBeInstanceOf(EmbeddingUnavailable);
    await expect(failure).rejects.toThrow('runtime-start-failed');
    expect(fake.calls).toHaveLength(0);
  });
  it('without a resolved runtime origin, is unavailable and calls nothing', async () => {
    setOllamaOrigin(null);
    const id = 'nomic-embed-text-v1.5',
      fake = fakeTransport(id);
    await expect(new LocalEmbedding({ transport: fake.transport }).verify(id)).rejects.toThrow(
      'local-model-unavailable',
    );
    expect(fake.calls).toHaveLength(0);
  });
});
