import { describe, expect, it } from 'vitest';
import { createOllamaProvider, OLLAMA_NO_MODEL_TEXT, OLLAMA_NOT_RUNNING, OLLAMA_TOO_OLD_TEXT } from './ollama.js';
import { ProviderError, type ToolChatDelta, type ToolDefinition } from './types.js';

/** SSE frames split every 7 characters, so a frame straddles chunks. */
const sse = (chunks: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const text = chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n';
      const e = new TextEncoder();
      for (let i = 0; i < text.length; i += 7) c.enqueue(e.encode(text.slice(i, i + 7)));
      c.close();
    },
  });
interface Sent {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  redirect: RequestInit['redirect'];
}
function fakeOllama(chunks: unknown[]) {
  const requests: Sent[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    requests.push({
      url,
      headers: { ...(init?.headers as Record<string, string>) },
      body: JSON.parse(String(init?.body)),
      redirect: init?.redirect,
    });
    return new Response(sse(chunks), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}
const collect = async (it: AsyncIterable<ToolChatDelta>) => {
  const out: ToolChatDelta[] = [];
  for await (const d of it) out.push(d);
  return out;
};
const TOOLS: ToolDefinition[] = [
  {
    name: 'search',
    description: 'Search.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  },
];
const delta = (d: Record<string, unknown>, finish: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason: finish }],
});
const signal = () => new AbortController().signal;
const ask = (fetchImpl: typeof fetch, baseUrl?: string) =>
  createOllamaProvider({ fetch: fetchImpl, ...(baseUrl === undefined ? {} : { baseUrl }) }).streamTools(
    'qwen3:14b',
    'sys',
    [{ role: 'user', content: 'q' }],
    TOOLS,
    signal(),
  );

// Value: protects=ask-backends "Switch to Ollama" + "Ask tool loop limits… / Ollama not running" (D4, D10);
// fails_when=the Ollama adapter adds auth, Bonsai sampling or reasoning_effort, leaves loopback, or a dead Ollama reads
// as anything but "not running"; seam=createOllamaProvider
describe('ollama provider', () => {
  it('streams text and tool calls', async () => {
    const { fetchImpl, requests } = fakeOllama([
      delta({ content: 'Let me ' }),
      delta({ content: 'look.' }),
      delta({
        tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'search', arguments: '{"que' } }],
      }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'ry":"Lisbon"}' } }] }),
      delta({}, 'tool_calls'),
      { choices: [], usage: { prompt_tokens: 50, completion_tokens: 7 } },
    ]);
    const out = await collect(ask(fetchImpl));
    expect(out).toEqual([
      { type: 'text', text: 'Let me ' },
      { type: 'text', text: 'look.' },
      { type: 'usage', inputTokens: 50, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { type: 'tool_call', call: { id: 'c1', name: 'search', arguments: { query: 'Lisbon' } } },
      { type: 'done', finish: 'stop' },
    ]);
    const sent = requests[0]!;
    expect(sent.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(sent.redirect).toBe('error');
    expect(Object.keys(sent.headers).map((k) => k.toLowerCase())).not.toContain('authorization');
    expect(sent.body).toMatchObject({
      model: 'qwen3:14b',
      stream: true,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'q' },
      ],
      tools: [{ type: 'function', function: { name: 'search', description: 'Search.' } }],
    });
    for (const key of ['reasoning_effort', 'temperature', 'top_p', 'top_k', 'min_p', 'max_tokens'])
      expect(sent.body).not.toHaveProperty(key);
    expect(createOllamaProvider({ fetch: fetchImpl }).id).toBe('ollama');
  });

  it("connection refused gives 'Ollama is not running on this Mac'", async () => {
    let sent = 0;
    const refused = (async () => {
      sent++;
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    const err = await collect(ask(refused)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ message: OLLAMA_NOT_RUNNING, provider: 'ollama', retryable: true });
    expect(OLLAMA_NOT_RUNNING).toBe('Ollama is not running on this Mac');
    expect(sent).toBe(1);
  });

  it('non-loopback base url is refused', async () => {
    for (const baseUrl of [
      'http://10.0.0.5:11434',
      'https://ollama.example.com',
      'http://127.0.0.1.example.com:11434',
    ]) {
      let sent = 0;
      const fetchImpl = (async () => {
        sent++;
        return new Response(sse([]));
      }) as unknown as typeof fetch;
      const err = await collect(ask(fetchImpl, baseUrl)).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect(err).toMatchObject({ retryable: false });
      expect(sent).toBe(0);
    }
  });

  it('stops mid-answer fails without fallback', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      let pulls = 0;
      // Ollama quits after the first frame: the socket resets while the answer streams.
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (pulls++ === 0)
            c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta({ content: 'Part' }))}\n\n`));
          else c.error(Object.assign(new TypeError('terminated'), { cause: { code: 'ECONNRESET' } }));
        },
      });
      return new Response(body, { status: 200 });
    }) as unknown as typeof fetch;
    const out: ToolChatDelta[] = [];
    const err = await (async () => {
      for await (const d of ask(fetchImpl)) out.push(d);
    })().catch((e: unknown) => e);
    expect(out).toEqual([{ type: 'text', text: 'Part' }]);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ message: OLLAMA_NOT_RUNNING, provider: 'ollama' });
    // One request, to this Mac's Ollama only: no second vendor, no other address.
    expect(urls).toEqual(['http://127.0.0.1:11434/v1/chat/completions']);
  });

  // Value: protects=ask-backends "Ollama model lists" / "Saved model removed" and the empty list (task 3.5);
  // fails_when=an empty route or a removed model sends a request elsewhere or fails without naming Settings;
  // seam=createOllamaProvider
  it('running with no installed model fails naming Settings, before any request', async () => {
    let sent = 0;
    const fetchImpl = (async () => {
      sent++;
      return new Response(sse([]));
    }) as unknown as typeof fetch;
    const err = await collect(
      createOllamaProvider({ fetch: fetchImpl, state: () => 'no-model' }).streamTools(
        '',
        'sys',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ message: OLLAMA_NO_MODEL_TEXT, retryable: false });
    expect(OLLAMA_NO_MODEL_TEXT).toContain('Settings');
    expect(sent).toBe(0);
  });

  it('a removed model fails naming the model and Settings', async () => {
    const fetchImpl = (async () =>
      Response.json(
        { error: { message: 'model "llama3.1:8b" not found, try pulling it first', type: 'api_error' } },
        { status: 404 },
      )) as unknown as typeof fetch;
    const err = await collect(
      createOllamaProvider({ fetch: fetchImpl }).streamTools(
        'llama3.1:8b',
        'sys',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as Error).message).toContain('llama3.1:8b');
    expect((err as Error).message).toContain('Settings');
    expect(err).toMatchObject({ retryable: false, status: 404 });
  });

  it('an Ollama the catalog found too old sends nothing', async () => {
    let sent = 0;
    const fetchImpl = (async () => {
      sent++;
      return new Response(sse([]));
    }) as unknown as typeof fetch;
    const err = await collect(
      createOllamaProvider({ fetch: fetchImpl, state: () => 'too-old' }).streamTools(
        'qwen3:14b',
        'sys',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ message: OLLAMA_TOO_OLD_TEXT, retryable: false });
    expect(sent).toBe(0);
  });

  // Value: protects=ask-backends "Ask tool loop limits… / Ollama not running" (D10) on the default path of an upgraded
  // Bonsai user (no Ollama model saved); fails_when=a stopped Ollama reads as "no installed model";
  // seam=createOllamaProvider state
  it('not running with no saved model says Ollama is not running, with Retry', async () => {
    let sent = 0;
    const fetchImpl = (async () => {
      sent++;
      return new Response(sse([]));
    }) as unknown as typeof fetch;
    for (const state of ['not-running', null] as const) {
      const err = await collect(
        createOllamaProvider({ fetch: fetchImpl, state: () => state }).streamTools(
          '',
          'sys',
          [{ role: 'user', content: 'q' }],
          TOOLS,
          signal(),
        ),
      ).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderError);
      expect(err).toMatchObject({ message: OLLAMA_NOT_RUNNING, retryable: true, provider: 'ollama' });
    }
    // Running with no usable model is the one case that names the empty list.
    const noModel = await collect(
      createOllamaProvider({ fetch: fetchImpl, state: () => 'no-model' }).streamTools(
        '',
        'sys',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    ).catch((e: unknown) => e);
    expect(noModel).toMatchObject({ message: OLLAMA_NO_MODEL_TEXT, retryable: false });
    expect(sent).toBe(0);
  });
});
