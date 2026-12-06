import { beforeEach, describe, expect, it } from 'vitest';
import { buildAnthropicToolMessages, createAnthropicProvider } from './anthropic.js';
import { ProviderError, resetMaxOutputCache, type ToolChatDelta, type ToolDefinition } from './types.js';

beforeEach(() => resetMaxOutputCache());

const frame = (obj: unknown) => `event: ${(obj as { type: string }).type}\ndata: ${JSON.stringify(obj)}\n\n`;
const sliced = (s: string, n: number) =>
  Array.from({ length: Math.ceil(s.length / n) }, (_, i) => s.slice(i * n, i * n + n));
const body = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      const e = new TextEncoder();
      for (const x of chunks) c.enqueue(e.encode(x));
      c.close();
    },
  });

function fakeFetch(sse: string) {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).includes('/v1/models/'))
      return new Response(JSON.stringify({ max_tokens: 64_000 }), { status: 200 });
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(body(sliced(sse, 9)), { status: 200 });
  }) as unknown as typeof fetch;
  return { fetchImpl, bodies };
}
const collect = async (it: AsyncIterable<ToolChatDelta>) => {
  const out: ToolChatDelta[] = [];
  for await (const d of it) out.push(d);
  return out;
};

const TOOLS: ToolDefinition[] = [
  {
    name: 'search',
    description: 'Search records.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
];
const start = frame({ type: 'message_start', message: { usage: { input_tokens: 50, output_tokens: 0 } } });
const end = (reason: string) =>
  frame({ type: 'message_delta', delta: { stop_reason: reason }, usage: { output_tokens: 20 } }) +
  frame({ type: 'message_stop' });
const toolUse = (index: number, id: string, name: string, parts: string[]) =>
  frame({ type: 'content_block_start', index, content_block: { type: 'tool_use', id, name, input: {} } }) +
  parts
    .map((p) => frame({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: p } }))
    .join('') +
  frame({ type: 'content_block_stop', index });

describe('anthropic streamTools', () => {
  it('streams plain text when the model uses no tool, and sends the tools', async () => {
    const { fetchImpl, bodies } = fakeFetch(
      start +
        frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi' } }) +
        end('end_turn'),
    );
    const out = await collect(
      createAnthropicProvider({ apiKey: 'k', fetchImpl }).streamTools(
        'm',
        'sys',
        [{ role: 'user', content: 'hello', cacheBreakpoint: true }],
        TOOLS,
        new AbortController().signal,
      ),
    );
    expect(out.filter((d) => d.type === 'text')).toEqual([{ type: 'text', text: 'Hi' }]);
    expect(out.at(-1)).toEqual({ type: 'done', finish: 'stop' });
    expect(bodies[0]).toMatchObject({
      system: 'sys',
      tool_choice: { type: 'auto' },
      tools: [{ name: 'search', description: 'Search records.', input_schema: TOOLS[0]!.inputSchema }],
      messages: [{ role: 'user', content: [{ type: 'text', text: 'hello', cache_control: { type: 'ephemeral' } }] }],
    });
  });

  it('assembles one tool call from input_json_delta fragments', async () => {
    const { fetchImpl } = fakeFetch(
      start +
        frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Let me look.' } }) +
        toolUse(1, 'toolu_1', 'search', ['{"que', 'ry": "Lis', 'bon"}']) +
        end('tool_use'),
    );
    const out = await collect(
      createAnthropicProvider({ apiKey: 'k', fetchImpl }).streamTools(
        'm',
        's',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        new AbortController().signal,
      ),
    );
    expect(out.filter((d) => d.type === 'tool_call')).toEqual([
      { type: 'tool_call', call: { id: 'toolu_1', name: 'search', arguments: { query: 'Lisbon' } } },
    ]);
    expect(out.map((d) => d.type)).toEqual(['usage', 'text', 'tool_call', 'usage', 'done']);
  });

  it('assembles two tool calls in one turn, and reads an empty input as {}', async () => {
    const { fetchImpl } = fakeFetch(
      start + toolUse(0, 'a', 'search', ['{"query":"x"}']) + toolUse(1, 'b', 'brief_context', []) + end('tool_use'),
    );
    const out = await collect(
      createAnthropicProvider({ apiKey: 'k', fetchImpl }).streamTools(
        'm',
        's',
        [{ role: 'user', content: 'q' }],
        TOOLS,
        new AbortController().signal,
      ),
    );
    expect(out.flatMap((d) => (d.type === 'tool_call' ? [d.call] : []))).toEqual([
      { id: 'a', name: 'search', arguments: { query: 'x' } },
      { id: 'b', name: 'brief_context', arguments: {} },
    ]);
  });

  it('raises a mid-stream error as a ProviderError', async () => {
    const { fetchImpl } = fakeFetch(
      start +
        frame({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'a', name: 'search', input: {} },
        }) +
        frame({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"q' } }) +
        frame({ type: 'error', error: { type: 'overloaded_error', message: 'busy' } }),
    );
    await expect(
      collect(
        createAnthropicProvider({ apiKey: 'k', fetchImpl }).streamTools(
          'm',
          's',
          [{ role: 'user', content: 'q' }],
          TOOLS,
          new AbortController().signal,
        ),
      ),
    ).rejects.toSatisfy((e: unknown) => e instanceof ProviderError && e.retryable);
  });

  it('asks for no tools on the final round, and plain stream() never emits tool calls', async () => {
    const { fetchImpl, bodies } = fakeFetch(
      start +
        toolUse(0, 'a', 'search', ['{}']) +
        frame({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ok' } }) +
        end('end_turn'),
    );
    const provider = createAnthropicProvider({ apiKey: 'k', fetchImpl });
    await collect(
      provider.streamTools('m', 's', [{ role: 'user', content: 'q' }], TOOLS, new AbortController().signal, {
        toolChoice: 'none',
      }),
    );
    expect(bodies[0]).toMatchObject({ tool_choice: { type: 'none' } });
    const plain: string[] = [];
    for await (const d of provider.stream('m', 's', [{ role: 'user', content: 'q' }], new AbortController().signal))
      plain.push(d.type);
    expect(plain).not.toContain('tool_call');
    expect(bodies[1]).not.toHaveProperty('tools');
  });

  it('converts a replayed transcript: text then tool_use, results merged into one user turn', () => {
    expect(
      buildAnthropicToolMessages([
        { role: 'user', content: 'q' },
        {
          role: 'assistant',
          content: 'Looking',
          toolCalls: [
            { id: 'a', name: 'search', arguments: { query: 'x' } },
            { id: 'b', name: 'get_record', arguments: { id: '1' } },
          ],
        },
        { role: 'tool', toolCallId: 'a', name: 'search', content: '{"records":[]}' },
        {
          role: 'tool',
          toolCallId: 'b',
          name: 'get_record',
          content: 'not found',
          isError: true,
          cacheBreakpoint: true,
        },
        { role: 'assistant', content: '' },
      ]),
    ).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'q' }] },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Looking' },
          { type: 'tool_use', id: 'a', name: 'search', input: { query: 'x' } },
          { type: 'tool_use', id: 'b', name: 'get_record', input: { id: '1' } },
        ],
      },
      {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'a', content: '{"records":[]}' },
          {
            type: 'tool_result',
            tool_use_id: 'b',
            content: 'not found',
            is_error: true,
            cache_control: { type: 'ephemeral' },
          },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: '(no answer)' }] },
    ]);
  });
});
