/** unify-ai-provider task 4.1 (D8): the OpenAI Ask provider over the OpenAI-compatible streaming client. */
import { expect, it, vi } from 'vitest';
import { createOpenAiProvider } from './openai.js';
import type { ToolChatDelta, ToolDefinition } from './types.js';

const key = 'synthetic-openai-key';
const tool: ToolDefinition = {
  name: 'search',
  description: 'Search records.',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
};

const ready = () =>
  new Response('data: {"choices":[{"delta":{"content":"Ready"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');

async function request(fetchImpl: typeof fetch, model: string, tools: ToolDefinition[] = [tool]) {
  const provider = createOpenAiProvider({ apiKey: key, fetchImpl });
  const deltas: ToolChatDelta[] = [];
  for await (const delta of provider.streamTools(
    model,
    'system',
    [{ role: 'user', content: 'question' }],
    tools,
    new AbortController().signal,
  ))
    deltas.push(delta);
  return deltas;
}

it('streams through the fixed OpenAI endpoint with a Bearer key, tools and no redirect', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(ready());
  await expect(request(fetchImpl, 'gpt-6-sol')).resolves.toEqual([
    { type: 'text', text: 'Ready' },
    { type: 'done', finish: 'stop' },
  ]);
  const [url, init] = fetchImpl.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/chat/completions');
  expect(init?.redirect).toBe('error');
  expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${key}`);
  const body = JSON.parse(String(init?.body));
  expect(body).toMatchObject({ stream: true, model: 'gpt-6-sol', reasoning_effort: 'none' });
  expect(body.tools).toEqual([expect.objectContaining({ type: 'function' })]);
  expect(body.tools[0].function.name).toBe('search');
});

it('sends reasoning effort "none" only with the default model', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => ready());
  await request(fetchImpl, 'gpt-6-luna');
  await request(fetchImpl, 'o5-mini', []);
  for (const [, init] of fetchImpl.mock.calls) {
    expect(JSON.parse(String(init?.body))).not.toHaveProperty('reasoning_effort');
  }
});

it('maps a 401 to a key error that never holds the key', async () => {
  const rejected = { error: { message: `Incorrect API key provided: ${key}` } };
  const fetchImpl = vi.fn<typeof fetch>();
  fetchImpl.mockResolvedValueOnce(Response.json(rejected, { status: 401 }));
  fetchImpl.mockResolvedValueOnce(new Response(`data: ${JSON.stringify(rejected)}\n\n`));
  const first = await request(fetchImpl, 'gpt-6-sol').catch((err: unknown) => err);
  expect(first).toMatchObject({ provider: 'openai', status: 401, retryable: false });
  expect((first as Error).message).not.toContain(key);
  expect((first as Error).message).toContain('[key]');
  const second = await request(fetchImpl, 'gpt-6-sol').catch((err: unknown) => err);
  expect(second).toMatchObject({ provider: 'openai' });
  expect((second as Error).message).not.toContain(key);
});

it('names OpenAI when the network fails', async () => {
  const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
  await expect(request(fetchImpl, 'gpt-6-sol')).rejects.toMatchObject({
    provider: 'openai',
    retryable: true,
    message: expect.stringContaining('OpenAI'),
  });
});
