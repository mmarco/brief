import { expect, it, vi } from 'vitest';
import { createOpenRouterProvider } from './openrouter.js';
import type { ToolChatDelta } from './types.js';
import { createLoopBackend } from '../../ask/backends/loop.js';
import { fakeHost } from '../../ask/backends/testing.js';

const key = 'synthetic-openrouter-key';
const model = 'z-ai/glm-5.3';

async function request(fetchImpl: typeof fetch, selectedModel = model) {
  const provider = createOpenRouterProvider({ apiKey: key, fetchImpl });
  const deltas: ToolChatDelta[] = [];
  for await (const delta of provider.streamTools(
    selectedModel,
    'system',
    [{ role: 'user', content: 'question' }],
    [],
    new AbortController().signal,
  ))
    deltas.push(delta);
  return deltas;
}

it('streams the requested slug through the fixed OpenRouter endpoint', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(
        ': OPENROUTER PROCESSING\n\n' +
          'data: {"choices":[{"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\n' +
          'data: [DONE]\n\n',
      ),
    );
  await expect(request(fetchImpl)).resolves.toEqual([
    { type: 'text', text: 'Ready' },
    { type: 'done', finish: 'stop' },
  ]);
  const [url, init] = fetchImpl.mock.calls[0]!;
  expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({ stream: true, model });
  expect(body).not.toHaveProperty('provider');
});

it('redacts the key in HTTP rejections and errors after streaming starts', async () => {
  const rejected = { error: { message: `Rejected ${key}` } };
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(Response.json(rejected, { status: 401 }));
  fetchImpl.mockResolvedValueOnce(new Response(`data: ${JSON.stringify(rejected)}\n\n`));
  await expect(request(fetchImpl)).rejects.toMatchObject({
    provider: 'openrouter',
    status: 401,
    retryable: false,
    message: expect.stringContaining('Rejected [key]'),
  });
  await expect(request(fetchImpl)).rejects.toMatchObject({
    provider: 'openrouter',
    message: 'OpenRouter: Rejected [key]',
  });
});

it('keeps Cerebras routing and the same OpenRouter key when returning a tool result', async () => {
  const first = { type: 'reasoning.text', text: 'Part one', index: 0 };
  const second = { type: 'reasoning.text', text: ' and two', index: 0 };
  const tool = {
    index: 0,
    id: 'call_1',
    type: 'function',
    function: { name: 'brief_context', arguments: '{}' },
  };
  const chunk = (delta: object, reason: string | null = null) =>
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason }] })}\n\n`;
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(
        chunk({ reasoning_details: [first] }) +
          chunk({ reasoning_details: [second], tool_calls: [tool] }, 'tool_calls'),
      ),
    )
    .mockResolvedValueOnce(new Response(chunk({ content: 'Ready' }, 'stop')));
  const backend = createLoopBackend('openrouter', { provider: createOpenRouterProvider({ apiKey: key, fetchImpl }) });
  const events = [];
  for await (const event of backend.run(
    { modelId: 'openai/gpt-oss-120b@cerebras', system: 'system', transcript: [{ role: 'user', content: 'question' }] },
    fakeHost(),
    new AbortController().signal,
  ))
    events.push(event);

  expect(events).toContainEqual({ type: 'text', text: 'Ready' });
  expect(fetchImpl.mock.calls).toHaveLength(2);
  for (const [, init] of fetchImpl.mock.calls) {
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: 'openai/gpt-oss-120b',
      provider: { only: ['cerebras'], allow_fallbacks: false },
    });
  }
  const body = JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body));
  expect(body.messages).toEqual([
    { role: 'system', content: 'system' },
    { role: 'user', content: 'question' },
    {
      role: 'assistant',
      content: '',
      reasoning_details: [first, second],
      tool_calls: [{ id: tool.id, type: tool.type, function: tool.function }],
    },
    expect.objectContaining({ role: 'tool', tool_call_id: 'call_1' }),
  ]);
});

it('surfaces an unavailable Cerebras route without retrying on another provider', async () => {
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { message: 'No Cerebras endpoints available' } }, { status: 404 }));
  await expect(request(fetchImpl, 'openai/gpt-oss-120b@cerebras')).rejects.toMatchObject({
    provider: 'openrouter',
    status: 404,
    message: expect.stringContaining('No Cerebras endpoints available'),
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
