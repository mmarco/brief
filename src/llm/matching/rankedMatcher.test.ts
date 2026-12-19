import { describe, expect, it } from 'vitest';
import { fakeDecisionApi } from '../decisions/testing.js';
import { classifyConversation, decideTarget, gateConversation, rankPriority } from './rankedMatcher.js';

const signal = () => new AbortController().signal;
const openRouter = (fetchImpl: typeof fetch) => ({
  provider: 'openrouter' as const,
  model: '~typesafe/jev-latest',
  apiKey: 'test-key',
  fetchImpl,
});

describe('rankPriority', () => {
  it('maps OpenRouter result indices to request-local IDs and rejects duplicate indices', async () => {
    const api = fakeDecisionApi(() =>
      Response.json({
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.4 },
        ],
      }),
    );
    const result = await rankPriority(
      { ...openRouter(api.fetchImpl), model: 'mongodb/rerank-2.5-lite' },
      {
        query: 'Plan the venue',
        documents: [
          { id: 'a', text: 'First' },
          { id: 'b', text: 'Second' },
        ],
        topK: 2,
      },
      signal(),
    );
    expect(result).toEqual({
      ok: true,
      scores: [
        { id: 'b', score: 0.9 },
        { id: 'a', score: 0.4 },
      ],
      comparableAcrossBatches: false,
    });
    expect(api.requests[0]).toMatchObject({
      url: 'https://openrouter.ai/api/v1/rerank',
      redirect: 'error',
      body: { model: 'mongodb/rerank-2.5-lite', query: 'Plan the venue', documents: ['First', 'Second'], top_n: 2 },
    });
    const duplicate = fakeDecisionApi(() =>
      Response.json({
        results: [
          { index: 0, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.4 },
        ],
      }),
    );
    await expect(
      rankPriority(
        openRouter(duplicate.fetchImpl),
        {
          query: 'x',
          documents: [
            { id: 'a', text: 'x' },
            { id: 'b', text: 'y' },
          ],
          topK: 2,
        },
        signal(),
      ),
    ).resolves.toEqual({ ok: false, reason: 'unreadable' });
  });

  it('refuses an oversized corpus without sending a partial rank', async () => {
    const api = fakeDecisionApi(() => Response.json({ results: [] }));
    const docs = Array.from({ length: 1001 }, (_, i) => ({ id: `d${i}`, text: 'x' }));
    await expect(
      rankPriority(openRouter(api.fetchImpl), { query: 'x', documents: docs, topK: 80 }, signal()),
    ).resolves.toEqual({ ok: false, reason: 'unsupported-corpus' });
    expect(api.requests).toHaveLength(0);
  });
});

describe('two-pass decision', () => {
  it('uses an existential conversation gate and a grounded per-target decision', async () => {
    const api = fakeDecisionApi(() => Response.json({ answers: { p: { noul: 0.7 } } }));
    const request = { state: 'Earlier: venue. Target: Which room?', questions: { p: 'Choose the venue' } };
    await gateConversation(openRouter(api.fetchImpl), request, signal());
    await decideTarget(openRouter(api.fetchImpl), request, signal());
    expect(api.requests).toHaveLength(2);
    const gate = (
      api.requests[0]!.body.questions as Record<string, { instructions: string; criteria: { true: string } }>
    ).p!;
    const target = (api.requests[1]!.body.questions as Record<string, { instructions: string }>).p!;
    expect(gate.instructions).toContain('any eligible incoming target in this conversation');
    expect(gate.criteria.true).toContain('At least one eligible incoming target');
    expect(target.instructions).toContain('Earlier messages only resolve references');
    expect(target.instructions).not.toContain('any eligible incoming target');
  });
});

describe('classifyConversation', () => {
  const request = {
    priorities: [{ id: 'p', text: 'Choose a venue' }],
    targets: [
      { id: 't1', text: 'Earlier: room. Target: Which one?' },
      { id: 't2', text: 'No thanks' },
    ],
  };

  it('accepts a complete OpenRouter structured response with explicit target coverage', async () => {
    const api = fakeDecisionApi(() =>
      Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                coveredTargetIds: ['t1', 't2'],
                pairs: [{ targetId: 't1', priorityId: 'p', score: 0.8 }],
              }),
            },
          },
        ],
        usage: { prompt_tokens: 50 },
      }),
    );
    await expect(classifyConversation(openRouter(api.fetchImpl), request, signal())).resolves.toEqual({
      ok: true,
      coveredTargetIds: ['t1', 't2'],
      pairs: [{ targetId: 't1', priorityId: 'p', score: 0.8 }],
      inputTokens: 50,
    });
    expect(api.requests[0]).toMatchObject({
      url: 'https://openrouter.ai/api/v1/chat/completions',
      body: {
        model: '~typesafe/jev-latest',
        response_format: { type: 'json_schema' },
        provider: { require_parameters: true },
      },
    });
  });

  it('rejects missing target coverage and unknown pairs', async () => {
    const api = fakeDecisionApi(() =>
      Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: {
              content: JSON.stringify({
                coveredTargetIds: ['t1'],
                pairs: [{ targetId: 'other', priorityId: 'p', score: 0.8 }],
              }),
            },
          },
        ],
      }),
    );
    await expect(classifyConversation(openRouter(api.fetchImpl), request, signal())).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
  });

  it('uses Anthropic output_config and reads its structured text block', async () => {
    const api = fakeDecisionApi(() =>
      Response.json({
        stop_reason: 'end_turn',
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              coveredTargetIds: ['t1', 't2'],
              pairs: [],
            }),
          },
        ],
        usage: { input_tokens: 37 },
      }),
    );
    const opts = {
      provider: 'anthropic' as const,
      model: 'claude-sonnet-5',
      apiKey: 'test-key',
      fetchImpl: api.fetchImpl,
    };
    await expect(classifyConversation(opts, request, signal())).resolves.toEqual({
      ok: true,
      coveredTargetIds: ['t1', 't2'],
      pairs: [],
      inputTokens: 37,
    });
    expect(api.requests[0]).toMatchObject({
      url: 'https://api.anthropic.com/v1/messages',
      redirect: 'error',
      body: { model: 'claude-sonnet-5', output_config: { format: { type: 'json_schema' } } },
    });
  });
});

// Value: protects=inbox-priorities one-stage matching on Ollama (D3); fails_when=the Ollama branch leaves loopback,
// drops the shared schema, streams, or stores a match from an answer that does not parse; seam=classifyConversation
describe('classifyConversation on ollama', () => {
  const request = {
    priorities: [{ id: 'p', text: 'Choose a venue' }],
    targets: [
      { id: 't1', text: 'Earlier: room. Target: Which one?' },
      { id: 't2', text: 'No thanks' },
    ],
  };
  /** A stub of the user's Ollama: records each request and answers `/api/chat` with `content`. */
  function fakeOllamaChat(content: string, extra: Record<string, unknown> = {}) {
    const requests: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      requests.push({
        url,
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
        headers: { ...(init?.headers as Record<string, string>) },
      });
      const res = Response.json({
        model: 'gemma3:4b',
        message: { role: 'assistant', content },
        done: true,
        done_reason: 'stop',
        prompt_eval_count: 42,
        ...extra,
      });
      Object.defineProperty(res, 'url', { value: url });
      return res;
    }) as unknown as typeof fetch;
    return { fetchImpl, requests };
  }
  const ollama = (fetchImpl: typeof fetch) => ({
    provider: 'ollama' as const,
    model: 'gemma3:4b',
    apiKey: '',
    fetchImpl,
  });

  it('ollama chat posts /api/chat with format schema', async () => {
    const api = fakeOllamaChat(JSON.stringify({ coveredTargetIds: ['t1', 't2'], pairs: [] }));
    await classifyConversation(ollama(api.fetchImpl), request, signal());
    expect(api.requests).toHaveLength(1);
    const sent = api.requests[0]!;
    expect(sent.url).toBe('http://127.0.0.1:11434/api/chat');
    expect(sent.body).toMatchObject({ model: 'gemma3:4b', stream: false });
    // The same JSON schema the OpenRouter and Anthropic adapters send.
    const openRouterApi = fakeDecisionApi(() => Response.json({}));
    await classifyConversation(openRouter(openRouterApi.fetchImpl), request, signal());
    const openRouterBody = openRouterApi.requests[0]!.body as {
      response_format: { json_schema: { schema: unknown } };
    };
    expect(sent.body.format).toEqual(openRouterBody.response_format.json_schema.schema);
    // Only the context window is set; sampling stays the model's own.
    expect(Object.keys(sent.body.options as Record<string, unknown>)).toEqual(['num_ctx']);
    expect(Object.keys(sent.headers).map((k) => k.toLowerCase())).not.toContain('authorization');
    expect((sent.body.messages as { role: string }[]).map((m) => m.role)).toEqual(['system', 'user']);
  });

  // Value: protects=the carried review finding that an Ollama matching batch (up to 48 KB) can exceed Ollama's default
  // context window, which drops the start of the prompt; fails_when=the request leaves num_ctx to Ollama's default or
  // sizes it below the request; seam=classifyConversation on ollama
  it('ollama chat sizes num_ctx to the request', async () => {
    const small = fakeOllamaChat(JSON.stringify({ coveredTargetIds: ['t1', 't2'], pairs: [] }));
    await classifyConversation(ollama(small.fetchImpl), request, signal());
    expect((small.requests[0]!.body.options as { num_ctx: number }).num_ctx).toBe(8192);

    const targets = Array.from({ length: 50 }, (_, i) => ({ id: `t${i}`, text: 'x'.repeat(780) }));
    const large = { priorities: request.priorities, targets };
    expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(40_000);
    const api = fakeOllamaChat(JSON.stringify({ coveredTargetIds: targets.map((t) => t.id), pairs: [] }));
    await expect(classifyConversation(ollama(api.fetchImpl), large, signal())).resolves.toMatchObject({ ok: true });
    expect((api.requests[0]!.body.options as { num_ctx: number }).num_ctx).toBe(32768);
  });

  it('parses decisions', async () => {
    const api = fakeOllamaChat(
      JSON.stringify({ coveredTargetIds: ['t2', 't1'], pairs: [{ targetId: 't1', priorityId: 'p', score: 0.75 }] }),
    );
    await expect(classifyConversation(ollama(api.fetchImpl), request, signal())).resolves.toEqual({
      ok: true,
      coveredTargetIds: ['t2', 't1'],
      pairs: [{ targetId: 't1', priorityId: 'p', score: 0.75 }],
      inputTokens: 42,
    });
  });

  it('unparseable answer stores nothing', async () => {
    for (const api of [
      fakeOllamaChat('Sure! Here are the matches: t1'),
      fakeOllamaChat(JSON.stringify({ coveredTargetIds: ['t1'], pairs: [] })),
      fakeOllamaChat(JSON.stringify({ coveredTargetIds: ['t1', 't2'], pairs: [] }), { done_reason: 'length' }),
    ]) {
      await expect(classifyConversation(ollama(api.fetchImpl), request, signal())).resolves.toEqual({
        ok: false,
        reason: 'unreadable',
      });
    }
    const down = (async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    }) as unknown as typeof fetch;
    await expect(classifyConversation(ollama(down), request, signal())).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });
});
