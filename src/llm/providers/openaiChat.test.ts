import { describe, expect, it } from 'vitest';
import {
  buildChatMessages,
  chatTools,
  parseArguments,
  streamChatCompletion,
  type ChatCompletionStream,
} from './openaiChat.js';
import { ProviderError, type ToolChatDelta } from './types.js';

/** SSE frames split every 5 characters, so frames and characters straddle chunks. */
const sse = (chunks: unknown[], raw = '') =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const bytes = new TextEncoder().encode(
        raw + chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') + 'data: [DONE]\n\n',
      );
      for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.slice(i, i + 5));
      c.close();
    },
  });
const delta = (d: Record<string, unknown>, finish: string | null = null) => ({
  choices: [{ index: 0, delta: d, finish_reason: finish }],
});
const collect = async (it: AsyncIterable<ToolChatDelta>) => {
  const out: ToolChatDelta[] = [];
  for await (const d of it) out.push(d);
  return out;
};

function request(chunks: unknown[], overrides: Partial<ChatCompletionStream> = {}) {
  const sent: Record<string, unknown>[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)));
    return new Response(sse(chunks), { status: 200 });
  }) as unknown as typeof fetch;
  const o: ChatCompletionStream = {
    provider: 'llmapi',
    fetchImpl,
    url: 'https://gw.example/v1/chat/completions',
    headers: {},
    body: { model: 'm' },
    signal: new AbortController().signal,
    now: () => 0,
    errorLabel: 'gateway',
    networkError: (err) => new ProviderError('llmapi', `net: ${String(err)}`, { retryable: true }),
    ...overrides,
  };
  return { o, sent };
}

describe('streamChatCompletion', () => {
  it('streams text with U+2028 intact, asks for usage, and reads cached tokens', async () => {
    const { o, sent } = request([
      delta({ content: 'line one' }),
      delta({ content: ' ✓' }),
      delta({}, 'stop'),
      { choices: [], usage: { prompt_tokens: 50, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 30 } } },
    ]);
    const out = await collect(streamChatCompletion(o));
    expect(out).toEqual([
      { type: 'text', text: 'line one' },
      { type: 'text', text: ' ✓' },
      { type: 'usage', inputTokens: 50, outputTokens: 4, cacheReadTokens: 30, cacheWriteTokens: 0 },
      { type: 'done', finish: 'stop' },
    ]);
    expect(sent[0]).toEqual({ stream: true, stream_options: { include_usage: true }, model: 'm' });
  });

  it('reads usage without cache details as zero cache reads', async () => {
    const { o } = request([
      { choices: [], usage: { prompt_tokens: 7, completion_tokens: 1, prompt_tokens_details: null } },
    ]);
    expect((await collect(streamChatCompletion(o)))[0]).toEqual({
      type: 'usage',
      inputTokens: 7,
      outputTokens: 1,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  });

  it('assembles fragmented calls in index order, with empty arguments as none and no replay by default', async () => {
    const { o } = request([
      delta({ tool_calls: [{ index: 1, id: 'b', type: 'function', function: { name: 'brief_', arguments: '' } }] }),
      delta({
        tool_calls: [
          {
            index: 0,
            id: 'a',
            type: 'function',
            function: { name: 'search', arguments: '{"qu' },
            extra_content: { google: { thought_signature: 'sig' } },
          },
        ],
      }),
      delta({ tool_calls: [{ index: 1, function: { name: 'context' } }] }),
      delta({ tool_calls: [{ index: 0, function: { arguments: 'ery":"x"}' } }] }),
      delta({}, 'tool_calls'),
    ]);
    const calls = (await collect(streamChatCompletion(o))).flatMap((d) => (d.type === 'tool_call' ? [d.call] : []));
    expect(calls).toEqual([
      { id: 'a', name: 'search', arguments: { query: 'x' } },
      { id: 'b', name: 'brief_context', arguments: {} },
    ]);
    expect(calls[0]).not.toHaveProperty('replay');
  });

  it("keeps a call's extra fields as replay when asked, merged across chunks", async () => {
    const { o } = request(
      [
        delta({
          tool_calls: [
            {
              index: 0,
              id: 'a',
              type: 'function',
              function: { name: 'search', arguments: '' },
              extra_content: { google: { thought_signature: 'sig-1' } },
            },
          ],
        }),
        delta({ tool_calls: [{ index: 0, function: { arguments: '{}' }, extra_content: { google: { other: 2 } } }] }),
      ],
      { captureReplay: true },
    );
    const calls = (await collect(streamChatCompletion(o))).flatMap((d) => (d.type === 'tool_call' ? [d.call] : []));
    expect(calls).toEqual([
      {
        id: 'a',
        name: 'search',
        arguments: {},
        replay: { extra_content: { google: { thought_signature: 'sig-1', other: 2 } } },
      },
    ]);
  });

  it('maps a length stop, skips keep-alives and malformed frames, and names calls without an id', async () => {
    const fetchImpl = (async () =>
      new Response(
        sse(
          [delta({ tool_calls: [{ index: 0, function: { name: 'search', arguments: '{' } }] }), delta({}, 'length')],
          ': ping\n\ndata: {nope\n\n',
        ),
      )) as unknown as typeof fetch;
    const out = await collect(streamChatCompletion(request([], { fetchImpl }).o));
    expect(out).toEqual([
      { type: 'tool_call', call: { id: 'call_1', name: 'search', arguments: {} } },
      { type: 'done', finish: 'length' },
    ]);
  });

  it("turns a mid-stream error chunk into the provider's error", async () => {
    const { o } = request([delta({ content: 'par' }), { error: { message: 'upstream overloaded' } }]);
    await expect(collect(streamChatCompletion(o))).rejects.toMatchObject({
      provider: 'llmapi',
      message: 'gateway: upstream overloaded',
    });
  });

  it('ends as cancelled when Stop is pressed mid-stream', async () => {
    const controller = new AbortController();
    // Like undici: aborting the request errors the body the reader is waiting on.
    const fetchImpl = (async (_u: string, init?: RequestInit) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(delta({ content: 'Hi' }))}\n\n`));
            init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
          },
        }),
      )) as unknown as typeof fetch;
    const out: ToolChatDelta[] = [];
    const reading = (async () => {
      for await (const d of streamChatCompletion(request([], { fetchImpl, signal: controller.signal }).o)) {
        out.push(d);
        if (d.type === 'text') controller.abort();
      }
    })();
    await reading.catch(() => undefined);
    expect(out[0]).toEqual({ type: 'text', text: 'Hi' });
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'cancelled' });
  });
});

describe('buildChatMessages', () => {
  it('sends one system message, "{}" for empty arguments, results by call id, and spreads replay back', () => {
    expect(
      buildChatMessages('s', [
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'c1',
              name: 'search',
              arguments: { query: 'x' },
              replay: { extra_content: { google: { thought_signature: 'sig' } } },
            },
            { id: 'c2', name: 'brief_context', arguments: {} },
          ],
        },
        { role: 'tool', toolCallId: 'c1', name: 'search', content: '[]' },
        { role: 'assistant', content: 'done' },
      ]),
    ).toEqual([
      { role: 'system', content: 's' },
      { role: 'user', content: 'q' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'search', arguments: '{"query":"x"}' },
            extra_content: { google: { thought_signature: 'sig' } },
          },
          { id: 'c2', type: 'function', function: { name: 'brief_context', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'c1', content: '[]' },
      { role: 'assistant', content: 'done' },
    ]);
  });

  it('maps tools to OpenAI function tools and parses arguments defensively', () => {
    expect(chatTools([{ name: 't', description: 'd', inputSchema: { type: 'object' } }])).toEqual([
      { type: 'function', function: { name: 't', description: 'd', parameters: { type: 'object' } } },
    ]);
    expect(parseArguments('')).toEqual({});
    expect(parseArguments('[1]')).toEqual({});
    expect(parseArguments('{"a":1}')).toEqual({ a: 1 });
  });
});
