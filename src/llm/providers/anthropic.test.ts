import { beforeEach, describe, expect, it } from 'vitest';
import { buildAnthropicMessages, createAnthropicProvider } from './anthropic.js';
import { ProviderError, resetMaxOutputCache, type ChatDelta, type ChatTurn } from './types.js';

// The max_tokens cache is module-level and survives between tests: without
// this, the first stream caches a ceiling and every later test skips its own
// models lookup, hiding whatever that test meant to prove.
beforeEach(() => resetMaxOutputCache());

/** Cut a payload into small slices so every frame straddles a chunk boundary. */
function sliced(payload: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < payload.length; i += size) out.push(payload.slice(i, i + size));
  return out;
}

function sseBody(chunks: string[]): NonNullable<Response['body']> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(enc.encode(c));
      controller.close();
    },
  });
}

function frame(obj: unknown): string {
  const json = JSON.stringify(obj);
  const type = (obj as { type?: string }).type ?? 'message';
  return `event: ${type}\ndata: ${json}\n\n`;
}

const HAPPY_SSE =
  frame({
    type: 'message_start',
    message: {
      usage: {
        input_tokens: 10,
        output_tokens: 0,
        cache_read_input_tokens: 4,
        cache_creation_input_tokens: 6,
      },
    },
  }) +
  frame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
  frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } }) +
  ': keep-alive\n\n' +
  frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }) +
  frame({ type: 'content_block_stop', index: 0 }) +
  frame({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 12 },
  }) +
  frame({ type: 'message_stop' });

interface Captured {
  url: string;
  init: RequestInit;
  body: Record<string, unknown>;
}

/**
 * A fetch double for BOTH calls a stream makes: the Models API lookup that
 * resolves max_tokens, then /v1/messages. Routing by URL matters — answering
 * the models lookup with an SSE body would make every test silently fall back
 * to DEFAULT_MAX_OUTPUT_TOKENS.
 *
 * `captured` holds the MESSAGES calls only, so existing assertions on
 * `captured[0]` still mean "the request that carried the prompt".
 */
function fetchReturning(
  body: NonNullable<Response['body']> | null,
  init: { status?: number; headers?: Record<string, string> } = {},
  modelMaxTokens: number | null = 128_000,
): { fetchImpl: typeof fetch; captured: Captured[]; modelCalls: string[] } {
  const captured: Captured[] = [];
  const modelCalls: string[] = [];
  const fetchImpl = (async (url: string | URL | Request, reqInit?: RequestInit) => {
    const href = String(url);
    if (href.includes('/v1/models/')) {
      modelCalls.push(href);
      return new Response(JSON.stringify(modelMaxTokens === null ? {} : { max_tokens: modelMaxTokens }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    captured.push({
      url: href,
      init: reqInit ?? {},
      body: JSON.parse(String(reqInit?.body ?? '{}')) as Record<string, unknown>,
    });
    return new Response(body, {
      status: init.status ?? 200,
      headers: init.headers ?? {},
    });
    // Justified cast: a hand-rolled fetch double, narrower than the DOM type.
  }) as unknown as typeof fetch;
  return { fetchImpl, captured, modelCalls };
}

async function collect(deltas: AsyncIterable<ChatDelta>): Promise<ChatDelta[]> {
  const out: ChatDelta[] = [];
  for await (const d of deltas) out.push(d);
  return out;
}

const TURNS: ChatTurn[] = [{ role: 'user', content: 'Who is Anna?' }];

describe('anthropic provider', () => {
  it('parses SSE frames across chunk boundaries', async () => {
    // 7 bytes at a time: every frame is split, several mid-JSON.
    const { fetchImpl } = fetchReturning(sseBody(sliced(HAPPY_SSE, 7)));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const deltas = await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal));

    const text = deltas
      .filter((d): d is Extract<ChatDelta, { type: 'text' }> => d.type === 'text')
      .map((d) => d.text)
      .join('');
    expect(text).toBe('Hello');
    expect(deltas.at(-1)).toEqual({ type: 'done', finish: 'stop' });
  });

  it('reports usage from message_start and message_delta', async () => {
    const { fetchImpl } = fetchReturning(sseBody([HAPPY_SSE]));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const deltas = await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal));
    const usage = deltas.filter((d): d is Extract<ChatDelta, { type: 'usage' }> => d.type === 'usage');
    expect(usage[0]).toEqual({
      type: 'usage',
      inputTokens: 10,
      outputTokens: 0,
      cacheReadTokens: 4,
      cacheWriteTokens: 6,
    });
    expect(usage.at(-1)).toEqual({
      type: 'usage',
      inputTokens: 10,
      outputTokens: 12,
      cacheReadTokens: 4,
      cacheWriteTokens: 6,
    });
  });

  it('maps stop_reason max_tokens to finish length (D54)', async () => {
    const sse =
      frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'x' } }) +
      frame({ type: 'message_delta', delta: { stop_reason: 'max_tokens' }, usage: { output_tokens: 9 } }) +
      frame({ type: 'message_stop' });
    const { fetchImpl } = fetchReturning(sseBody([sse]));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const deltas = await collect(provider.stream('claude-opus-5', 'sys', TURNS, new AbortController().signal));
    expect(deltas.at(-1)).toEqual({ type: 'done', finish: 'length' });
  });

  it('asks for the model maximum output and streams (D54/D68)', async () => {
    const { fetchImpl, captured } = fetchReturning(sseBody([HAPPY_SSE]));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal));
    const sent = captured[0]!;
    expect(sent.url).toBe('https://api.anthropic.com/v1/messages');
    expect(sent.body.max_tokens).toBe(128_000);
    expect(sent.body.stream).toBe(true);
    expect(sent.body.model).toBe('claude-sonnet-5');
    expect(sent.body.system).toBe('sys');
    const headers = sent.init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-test');
    expect(headers['anthropic-version']).toBe('2023-06-01');
  });

  it('does not spend a models lookup, or poison the cache, when Stop came first', async () => {
    // The regression: resolveMaxOutputTokens used to run before any abort
    // check and swallow the AbortError, caching DEFAULT_MAX_OUTPUT_TOKENS as
    // the model's real ceiling. Every later call in the process then asked
    // for 32,000 instead of the model's maximum, and the only visible symptom
    // was shorter answers. The old abort test passed throughout: it asserted
    // the cancelled delta and nothing else.
    const aborted = new AbortController();
    aborted.abort();

    const pre = fetchReturning(sseBody([HAPPY_SSE]));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl: pre.fetchImpl });
    expect(await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, aborted.signal))).toEqual([
      { type: 'done', finish: 'cancelled' },
    ]);
    // Nothing went out at all: no models lookup, no messages call.
    expect(pre.modelCalls).toEqual([]);
    expect(pre.captured).toEqual([]);

    // And the cache is clean, so a real call still gets the real ceiling.
    const after = fetchReturning(sseBody([HAPPY_SSE]), {}, 128_000);
    const live = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl: after.fetchImpl });
    await collect(live.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal));
    expect(after.captured[0]!.body.max_tokens).toBe(128_000);
  });

  it('honors BRIEF_LLM_MAX_OUTPUT', async () => {
    const { fetchImpl, captured } = fetchReturning(sseBody([HAPPY_SSE]));
    const provider = createAnthropicProvider({
      apiKey: 'sk-test',
      fetchImpl,
      env: { BRIEF_LLM_MAX_OUTPUT: '2048' },
    });
    await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal));
    expect(captured[0]!.body.max_tokens).toBe(2048);
  });

  it('puts cache_control on the last block of the flagged turn only (D62)', () => {
    const messages = buildAnthropicMessages([
      { role: 'user', content: 'turn 1' },
      { role: 'assistant', content: 'answer 1' },
      { role: 'user', content: 'turn 2', cacheBreakpoint: true },
    ]);
    expect(messages[0]!.content.at(-1)!.cache_control).toBeUndefined();
    expect(messages[1]!.content.at(-1)!.cache_control).toBeUndefined();
    expect(messages[2]!.content.at(-1)!.cache_control).toEqual({ type: 'ephemeral' });
    expect(messages[2]!.content).toHaveLength(1);
    expect(messages[2]!.role).toBe('user');
  });

  it('sends the cache breakpoint through the wire body', async () => {
    const { fetchImpl, captured } = fetchReturning(sseBody([HAPPY_SSE]));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    await collect(
      provider.stream(
        'claude-sonnet-5',
        'sys',
        [{ role: 'user', content: 'q', cacheBreakpoint: true }],
        new AbortController().signal,
      ),
    );
    expect(captured[0]!.body.messages).toEqual([
      {
        role: 'user',
        content: [{ type: 'text', text: 'q', cache_control: { type: 'ephemeral' } }],
      },
    ]);
  });

  it('turns a 429 into a retryable ProviderError carrying Retry-After', async () => {
    const { fetchImpl } = fetchReturning(sseBody(['rate limited']), {
      status: 429,
      headers: { 'retry-after': '3' },
    });
    const provider = createAnthropicProvider({
      apiKey: 'sk-test',
      fetchImpl,
      now: () => Date.parse('2026-09-15T12:00:00Z'),
    });
    const err = await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal)).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ProviderError);
    const pe = err as ProviderError;
    expect(pe.status).toBe(429);
    expect(pe.retryable).toBe(true);
    expect(pe.retryAfterMs).toBe(3000);
    expect(pe.provider).toBe('anthropic');
  });

  it('turns a 400 into a non-retryable ProviderError (D56)', async () => {
    const { fetchImpl } = fetchReturning(sseBody(['bad request']), { status: 400 });
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const err = (await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal)).catch(
      (e: unknown) => e,
    )) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(400);
    expect(err.retryable).toBe(false);
  });

  it('turns an overloaded error event into a retryable ProviderError', async () => {
    const sse = frame({
      type: 'error',
      error: { type: 'overloaded_error', message: 'Overloaded' },
    });
    const { fetchImpl } = fetchReturning(sseBody([sse]));
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const err = (await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal)).catch(
      (e: unknown) => e,
    )) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.retryable).toBe(true);
    expect(err.message).toContain('Overloaded');
  });

  it('turns a network failure into a retryable ProviderError', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const err = (await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, new AbortController().signal)).catch(
      (e: unknown) => e,
    )) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBeNull();
    expect(err.retryable).toBe(true);
  });

  it('ends with finish cancelled when the caller aborts', async () => {
    const fetchImpl = (async () => {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }) as unknown as typeof fetch;
    const provider = createAnthropicProvider({ apiKey: 'sk-test', fetchImpl });
    const controller = new AbortController();
    controller.abort();
    const deltas = await collect(provider.stream('claude-sonnet-5', 'sys', TURNS, controller.signal));
    expect(deltas).toEqual([{ type: 'done', finish: 'cancelled' }]);
  });
});
