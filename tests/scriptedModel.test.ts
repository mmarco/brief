/**
 * complete-uat-ws06-ask-sessions D7: the test-only scripted model behind the llama-server wire format. It must stream
 * like llama-server, record what Brief sent, count aborted requests and never listen beyond loopback.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ScriptedModel, hold, status, text, toolCall } from '../e2e/helpers/scriptedModel';

const post = (url: string, body: object, signal?: AbortSignal): Promise<Response> =>
  fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

/** The SSE `data:` payloads of a response, `[DONE]` excluded. */
async function events(res: Response): Promise<Array<Record<string, unknown>>> {
  const raw = await res.text();
  return raw
    .split('\n\n')
    .map((block) => block.replace(/^data: /, '').trim())
    .filter((data) => data !== '' && data !== '[DONE]')
    .map((data) => JSON.parse(data) as Record<string, unknown>);
}

const question = { messages: [{ role: 'user', content: 'What is the plan?' }], tools: [{}] };

describe('ScriptedModel', () => {
  let model: ScriptedModel | null = null;
  afterEach(async () => {
    await model?.stop();
    model = null;
  });

  it('streams text chunks with their delay and records the request', async () => {
    model = new ScriptedModel();
    model.script(() => text(['Hello ', 'there'], { delayMs: 60 }));
    await model.start();
    const started = Date.now();
    const res = await post(model.url, question);
    const chunks = await events(res);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const content = chunks
      .map((c) => (c.choices as Array<{ delta: { content?: string } }>)[0]?.delta.content ?? '')
      .join('');
    expect(content).toBe('Hello there');
    expect((chunks.at(-1)?.choices as Array<{ finish_reason?: string }>)[0]?.finish_reason).toBe('stop');
    expect(model.requests).toHaveLength(1);
    expect(model.requests[0]?.messages[0]?.content).toBe('What is the plan?');
  });

  it('answers a tool call in the llama-server SSE shape', async () => {
    model = new ScriptedModel();
    model.script(() => toolCall('search', { query: 'plan' }));
    await model.start();
    const chunks = await events(await post(model.url, question));
    const call = (chunks[0]?.choices as Array<{ delta: { tool_calls: Array<Record<string, unknown>> } }>)[0]?.delta
      .tool_calls[0];
    expect(call).toMatchObject({
      index: 0,
      type: 'function',
      function: { name: 'search', arguments: '{"query":"plan"}' },
    });
    expect(String(call?.id)).toMatch(/^call_\d+$/);
    expect((chunks.at(-1)?.choices as Array<{ finish_reason?: string }>)[0]?.finish_reason).toBe('tool_calls');
  });

  it('returns 429 with Retry-After', async () => {
    model = new ScriptedModel();
    model.script(() => status(429, { retryAfterSeconds: 1, message: 'slow down' }));
    await model.start();
    const res = await post(model.url, question);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe('1');
    expect(await res.json()).toEqual({ error: { message: 'slow down' } });
  });

  it('hold keeps the response open until release', async () => {
    model = new ScriptedModel();
    const held = hold();
    model.script(() => held.reply);
    await model.start();
    let settled = false;
    const pending = post(model.url, question).then(async (res) => {
      settled = true;
      return events(res);
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(settled).toBe(false);
    held.release(text('Released'));
    const chunks = await pending;
    expect((chunks[0]?.choices as Array<{ delta: { content?: string } }>)[0]?.delta.content).toBe('Released');
  });

  it('counts a client abort', async () => {
    model = new ScriptedModel();
    const held = hold();
    model.script(() => held.reply);
    await model.start();
    const controller = new AbortController();
    const pending = post(model.url, question, controller.signal).catch(() => null);
    await expect.poll(() => model?.requests.length ?? 0).toBe(1);
    controller.abort();
    await pending;
    await expect.poll(() => model?.aborted ?? 0).toBe(1);
    held.release(text('too late'));
  });

  it('answers the health check', async () => {
    model = new ScriptedModel();
    await model.start();
    const res = await fetch(`${model.url}/health`);
    expect(await res.json()).toEqual({ status: 'ok' });
  });

  it('refuses to listen on a non-loopback host', () => {
    expect(() => new ScriptedModel({ host: '0.0.0.0' })).toThrow(/loopback/);
  });
});
