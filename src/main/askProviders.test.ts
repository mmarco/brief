import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LlmRoute } from '../llm/askRoute';
import { createLlmapiLimiter, LLMAPI_MATCH_CEILING } from '../llm/llmapiLimiter';
import { backgroundAskStep } from './askProviders';
import { cachedOllamaCatalog, readOllamaCatalog, resetOllamaCatalogCache } from '../llm/ollamaModels';
import { OLLAMA_NOT_RUNNING } from '../llm/providers/ollama';

const route: LlmRoute = { backend: 'llmapi', tier: 1, modelId: 'm', downgradeReason: null, reasoningEffort: null };
const collect = async <T>(it: AsyncIterable<T>) => {
  const out: T[] = [];
  for await (const d of it) out.push(d);
  return out;
};
const ok = () =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '[]' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`,
          ),
        );
        c.close();
      },
    }),
  );

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the background Ask step (Group suggestions) and the llmapi.ai limiter (add-inbox-priorities D3)', () => {
  it('counts each LLM API request and its Retry-After, and opens no Ask answer', async () => {
    const limiter = createLlmapiLimiter({ now: () => 0 });
    const askStarted = vi.spyOn(limiter, 'askStarted');
    const recordAsk = vi.spyOn(limiter, 'recordAsk');
    // No test calls llmapi.ai: the provider's default fetch is this stub.
    const responses = [ok, () => new Response('{}', { status: 429, headers: { 'retry-after': '27' } })];
    const recordedAtSend: number[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        recordedAtSend.push(recordAsk.mock.calls.length);
        return responses.shift()!();
      }),
    );
    const step = backgroundAskStep(() => ({ LLMAPI_API_KEY: 'test-key' }), limiter);
    const run = () =>
      collect(step(route)('m', 'sys', [{ role: 'user', content: 'q' }], [], 'none', new AbortController().signal));

    await run();
    for (let i = 1; i < LLMAPI_MATCH_CEILING - 1; i++) limiter.recordAsk();
    // 23 requests in the window, the group-suggestion request among them: one more matching start fits.
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
    expect(limiter.tryStartMatch()).toMatchObject({ ok: false });

    const err = await run().catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 429, retryAfterMs: 27_000 });
    // Each request was recorded before it was sent: the first as request 1, the second after the 22 recorded above.
    expect(recordedAtSend).toEqual([1, LLMAPI_MATCH_CEILING]);
    expect(askStarted).not.toHaveBeenCalled();
  });

  it('holds matching for the provider wait a 429 gives', async () => {
    const limiter = createLlmapiLimiter({ now: () => 0 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 429, headers: { 'retry-after': '27' } })),
    );
    const step = backgroundAskStep(() => ({ LLMAPI_API_KEY: 'test-key' }), limiter);
    await collect(
      step(route)('m', 'sys', [{ role: 'user', content: 'q' }], [], 'none', new AbortController().signal),
    ).catch(() => null);
    expect(limiter.tryStartMatch()).toEqual({ ok: false, waitMs: 27_000 });
  });

  // Value: protects=merge of add-openrouter-ask-backend: OpenRouter is another provider with its own limit, so its
  // requests and a 429's Retry-After never count in the llmapi.ai limiter; fails_when=OpenRouter reuses the llmapi
  // provider path or its limiter hooks
  it('leaves the limiter untouched for an OpenRouter request and its 429', async () => {
    const limiter = createLlmapiLimiter({ now: () => 0 });
    const recordAsk = vi.spyOn(limiter, 'recordAsk');
    const providerWait = vi.spyOn(limiter, 'providerWait');
    const urls: string[] = [];
    // No test calls OpenRouter: the provider's default fetch is this stub.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(String(url));
        return new Response('{}', { status: 429, headers: { 'retry-after': '27' } });
      }),
    );
    const step = backgroundAskStep(() => ({ OPENROUTER_API_KEY: 'test-key' }), limiter);
    await collect(
      step({ ...route, backend: 'openrouter' })(
        'm',
        'sys',
        [{ role: 'user', content: 'q' }],
        [],
        'none',
        new AbortController().signal,
      ),
    ).catch(() => null);
    expect(urls).toEqual(['https://openrouter.ai/api/v1/chat/completions']);
    expect(recordAsk).not.toHaveBeenCalled();
    expect(providerWait).not.toHaveBeenCalled();
    expect(limiter.tryStartMatch()).toEqual({ ok: true });
  });
});

// Value: protects=ask-backends "Ollama not running" (D10) through main's wiring: the Ollama provider reads the cached
// catalog state, so a stopped Ollama with no saved model says so, with Retry; fails_when=askProviders stops passing
// the catalog state; seam=backgroundAskStep + cachedOllamaCatalog
describe('the Ollama provider follows the cached catalog state', () => {
  afterEach(() => resetOllamaCatalogCache());
  it('not running and no saved model: Ollama is not running on this Mac, and nothing is sent', async () => {
    const refused = vi.fn(async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    });
    await readOllamaCatalog({ refresh: true, transport: refused as unknown as typeof fetch });
    expect(cachedOllamaCatalog()?.state).toBe('not-running');
    const chat = vi.fn();
    vi.stubGlobal('fetch', chat);
    const step = backgroundAskStep(() => ({}));
    const err = await collect(
      step({ ...route, backend: 'ollama', tier: 0, modelId: '' })(
        '',
        'sys',
        [{ role: 'user', content: 'q' }],
        [],
        'none',
        new AbortController().signal,
      ),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ message: OLLAMA_NOT_RUNNING, retryable: true });
    expect(chat).not.toHaveBeenCalled();
  });
});
