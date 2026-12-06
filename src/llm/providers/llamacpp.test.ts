import { describe, expect, it } from 'vitest';
import {
  buildLlamaCppMessages,
  createLlamaCppProvider,
  LLAMACPP_NOT_RUNNING,
  loopbackBaseUrl,
  probeLlamaServer,
  resolveLlamaCppUrl,
} from './llamacpp.js';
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
function fakeServer(chunks: unknown[]) {
  const requests: { url: string; body: Record<string, unknown>; redirect: RequestInit['redirect'] }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    requests.push({ url, body: JSON.parse(String(init?.body)), redirect: init?.redirect });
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
const usage = { choices: [], usage: { prompt_tokens: 120, completion_tokens: 9 } };
const signal = () => new AbortController().signal;

describe('llama.cpp streamTools', () => {
  it('assembles fragmented tool calls, drops reasoning, and sends the model card settings', async () => {
    const { fetchImpl, requests } = fakeServer([
      delta({ reasoning_content: 'Thinking about Lisbon…' }),
      delta({
        tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'search', arguments: '{"que' } }],
      }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'ry":"Lisbon"}' } }] }),
      delta({
        tool_calls: [{ index: 1, id: 'c2', type: 'function', function: { name: 'brief_context', arguments: '' } }],
      }),
      delta({}, 'tool_calls'),
      usage,
    ]);
    const out = await collect(
      createLlamaCppProvider({ fetchImpl }).streamTools(
        'Ternary-Bonsai-2-27B',
        'sys',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    );
    expect(out).toEqual([
      { type: 'usage', inputTokens: 120, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { type: 'tool_call', call: { id: 'c1', name: 'search', arguments: { query: 'Lisbon' } } },
      { type: 'tool_call', call: { id: 'c2', name: 'brief_context', arguments: {} } },
      { type: 'done', finish: 'stop' },
    ]);
    expect(requests[0]!.url).toBe('http://127.0.0.1:8080/v1/chat/completions');
    expect(requests[0]!.body).toMatchObject({
      model: 'Ternary-Bonsai-2-27B',
      stream: true,
      reasoning_effort: 'medium',
      temperature: 1,
      top_p: 0.95,
      top_k: 20,
      min_p: 0.05,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'q' },
      ],
      tools: [
        { type: 'function', function: { name: 'search', description: 'Search.', parameters: TOOLS[0]!.inputSchema } },
      ],
    });
    // D46: Brief does not cap the output.
    expect(requests[0]!.body).not.toHaveProperty('max_tokens');
    // A redirect must not carry the prompt off the Mac.
    expect(requests[0]!.redirect).toBe('error');
  });

  it('streams text, reads a length stop, and leaves tools out on the final round', async () => {
    const { fetchImpl, requests } = fakeServer([
      delta({ content: 'Hel' }),
      delta({ content: 'lo' }),
      delta({}, 'length'),
    ]);
    const out = await collect(
      createLlamaCppProvider({ fetchImpl }).streamTools('m', 's', [{ role: 'user', content: 'q' }], TOOLS, signal(), {
        toolChoice: 'none',
      }),
    );
    expect(out.flatMap((d) => (d.type === 'text' ? [d.text] : [])).join('')).toBe('Hello');
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'length' });
    expect(requests[0]!.body).not.toHaveProperty('tools');
  });

  it('reads unparseable arguments as none rather than failing the answer', async () => {
    const { fetchImpl } = fakeServer([
      delta({ tool_calls: [{ index: 0, function: { name: 'search', arguments: '// // //' } }] }),
    ]);
    const out = await collect(
      createLlamaCppProvider({ fetchImpl }).streamTools('m', 's', [{ role: 'user', content: 'q' }], TOOLS, signal()),
    );
    expect(out.find((d) => d.type === 'tool_call')).toEqual({
      type: 'tool_call',
      call: { id: 'call_1', name: 'search', arguments: {} },
    });
  });

  it('replays calls with JSON arguments ("{}" when empty), results by call id, and one system message', () => {
    expect(
      buildLlamaCppMessages('s', [
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'c1', name: 'search', arguments: { query: 'x' } },
            { id: 'c2', name: 'brief_context', arguments: {} },
          ],
        },
        { role: 'tool', toolCallId: 'c1', name: 'search', content: '{"records":[]}' },
        { role: 'tool', toolCallId: 'c2', name: 'brief_context', content: '{}' },
        { role: 'assistant', content: 'Nothing found.' },
      ]),
    ).toEqual([
      { role: 'system', content: 's' },
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          { id: 'c1', type: 'function', function: { name: 'search', arguments: '{"query":"x"}' } },
          { id: 'c2', type: 'function', function: { name: 'brief_context', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '{"records":[]}' },
      { role: 'tool', tool_call_id: 'c2', content: '{}' },
      { role: 'assistant', content: 'Nothing found.' },
    ]);
  });

  it('says llama-server is not running on a refused connection, as a retryable failure', async () => {
    const refused = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    const err = await collect(
      createLlamaCppProvider({ fetchImpl: refused }).streamTools(
        'm',
        's',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ message: LLAMACPP_NOT_RUNNING, retryable: true, provider: 'llamacpp' });
  });

  it('refuses a non-loopback address before sending anything', async () => {
    let sent = 0;
    const fetchImpl = (async () => {
      sent++;
      return new Response(sse([]));
    }) as unknown as typeof fetch;
    const err = await collect(
      createLlamaCppProvider({ fetchImpl, baseUrl: 'http://10.0.0.5:8080' }).streamTools(
        'm',
        's',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        signal(),
      ),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({ retryable: false, message: expect.stringContaining('must run on this computer') });
    expect(sent).toBe(0);
    expect(loopbackBaseUrl('http://localhost:9931/')).toBe('http://localhost:9931');
    expect(loopbackBaseUrl('http://[::1]:8080')).toBe('http://[::1]:8080');
    expect(() => loopbackBaseUrl('http://127.0.0.1.example.com:8080')).toThrow(ProviderError);
  });

  it('streams a plain chat without tools, skipping a malformed frame', async () => {
    const requests: Record<string, unknown>[] = [];
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        const e = new TextEncoder();
        c.enqueue(
          e.encode(
            `: keep-alive\n\ndata: {not json\n\ndata: ${JSON.stringify(delta({ content: 'Hi' }))}\n\ndata: ${JSON.stringify(usage)}\n\ndata: [DONE]\n\n`,
          ),
        );
        c.close();
      },
    });
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      requests.push(JSON.parse(String(init?.body)));
      return new Response(body);
    }) as unknown as typeof fetch;
    const out: unknown[] = [];
    for await (const d of createLlamaCppProvider({ fetchImpl }).stream(
      'm',
      'sys',
      [{ role: 'user', content: 'q' }],
      signal(),
    ))
      out.push(d);
    expect(out).toEqual([
      { type: 'text', text: 'Hi' },
      { type: 'usage', inputTokens: 120, outputTokens: 9, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { type: 'done', finish: 'stop' },
    ]);
    expect(requests[0]).toMatchObject({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'q' },
      ],
    });
    expect(requests[0]).not.toHaveProperty('tools');
  });

  it('surfaces an error frame from llama-server as a provider error', async () => {
    const { fetchImpl } = fakeServer([
      delta({ content: 'par' }),
      { error: { message: 'the request exceeds the available context size' } },
    ]);
    const err = await collect(
      createLlamaCppProvider({ fetchImpl }).streamTools('m', 's', [{ role: 'user', content: 'q' }], TOOLS, signal()),
    ).catch((e: unknown) => e);
    expect(err).toMatchObject({
      provider: 'llamacpp',
      message: 'llama-server: the request exceeds the available context size',
    });
  });

  it('refuses an address that is not a URL, or not http(s)', () => {
    expect(() => loopbackBaseUrl('127.0.0.1:8080/')).toThrow(/not a URL|must run on this computer/);
    expect(() => loopbackBaseUrl('ftp://127.0.0.1:8080')).toThrow(/must run on this computer/);
  });

  it('ends as cancelled when Stop is pressed before the request', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = (async (_u: string, init?: RequestInit) => {
      init?.signal?.throwIfAborted();
      return new Response(sse([]));
    }) as unknown as typeof fetch;
    expect(
      await collect(
        createLlamaCppProvider({ fetchImpl }).streamTools(
          'm',
          's',
          [{ role: 'user', content: 'q' }],
          TOOLS,
          controller.signal,
        ),
      ),
    ).toEqual([{ type: 'done', finish: 'cancelled' }]);
  });
});

describe('probeLlamaServer', () => {
  const answering = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch;
  it('reads /health as ready, loading or not running', async () => {
    expect(await probeLlamaServer({ fetchImpl: answering(200) })).toBe('ready');
    expect(await probeLlamaServer({ fetchImpl: answering(503) })).toBe('loading');
    expect(await probeLlamaServer({ fetchImpl: answering(404) })).toBe('not-running');
    const down = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await probeLlamaServer({ fetchImpl: down })).toBe('not-running');
    expect(await probeLlamaServer({ fetchImpl: answering(200), baseUrl: 'http://192.168.1.2:8080' })).toBe(
      'not-running',
    );
  });
});

// Value: protects=ask-backends "Brief manages the local model" (address): the provider talks to Brief's own server when
// it runs, else the configured external one, else the default; fails_when=a managed port is ignored or the env URL stops
// naming the external server; seam=resolveLlamaCppUrl
describe('resolveLlamaCppUrl', () => {
  it("prefers Brief's managed server, then BRIEF_LLM_LLAMACPP_URL, then the default", () => {
    expect(resolveLlamaCppUrl('http://127.0.0.1:41001', { BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:9000' })).toBe(
      'http://127.0.0.1:41001',
    );
    expect(resolveLlamaCppUrl(null, { BRIEF_LLM_LLAMACPP_URL: 'http://127.0.0.1:9000' })).toBe('http://127.0.0.1:9000');
    expect(resolveLlamaCppUrl(null, {})).toBe('http://127.0.0.1:8080');
    expect(resolveLlamaCppUrl(null, { BRIEF_LLM_LLAMACPP_URL: '  ' })).toBe('http://127.0.0.1:8080');
  });
});
