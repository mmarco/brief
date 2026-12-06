/** unify-ai-provider task 5.3 (D4): the OpenAI decision client against the recorded response shape. */
import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/openai-decisions.json';
import { openAiDecide } from './openAiDecisions.js';
import { fakeDecisionApi, unreadErrorResponse } from './testing.js';

const KEY = 'synthetic-openai-decisions-key';
const signal = () => new AbortController().signal;
const questions = { p1: 'Ship the Q1 plan', p2: 'Hire a designer', p3: 'Plan the offsite' };
const decide = (fetchImpl: typeof fetch, q: Record<string, string> = questions) =>
  openAiDecide(
    { apiKey: KEY, model: 'gpt-6-luna', fetchImpl },
    { state: 'Can you send the Q1 plan?', questions: q },
    signal(),
  );

describe('openAiDecide', () => {
  it('posts the input and one predicate question per priority to the fixed decisions route', async () => {
    const { fetchImpl, requests } = fakeDecisionApi(() => Response.json(fixture));
    await decide(fetchImpl);
    const req = requests[0]!;
    expect(req.url).toBe('https://api.openai.com/v1/decisions');
    expect(req.method).toBe('POST');
    expect(req.redirect).toBe('error');
    expect(req.headers).toEqual({ 'content-type': 'application/json', authorization: `Bearer ${KEY}` });
    expect(req.body).toEqual({
      model: 'gpt-6-luna',
      input: 'Can you send the Q1 plan?',
      questions: [
        {
          type: 'predicate',
          name: 'p1',
          instructions:
            'Does acting on this inbox message move this priority of the reader forward: "Ship the Q1 plan"',
        },
        {
          type: 'predicate',
          name: 'p2',
          instructions: 'Does acting on this inbox message move this priority of the reader forward: "Hire a designer"',
        },
        {
          type: 'predicate',
          name: 'p3',
          instructions:
            'Does acting on this inbox message move this priority of the reader forward: "Plan the offsite"',
        },
      ],
    });
  });

  it('maps answers[].name and probability to ids, leaves a refused id out, and reads the input tokens', async () => {
    const { fetchImpl } = fakeDecisionApi(() => Response.json(fixture));
    await expect(decide(fetchImpl)).resolves.toEqual({ ok: true, answers: { p1: 0.87, p2: 0.02 }, inputTokens: 640 });
  });

  it('leaves out a name it did not ask, a probability outside 0 to 1 and a non-number', async () => {
    const { fetchImpl } = fakeDecisionApi(() =>
      Response.json({
        answers: [
          { type: 'predicate', name: 'p1', probability: 1.2 },
          { type: 'predicate', name: 'p2', probability: '0.4' },
          { type: 'predicate', name: 'other', probability: 0.9 },
          { type: 'predicate', name: '__proto__', probability: 0.3 },
          { type: 'predicate', name: 'p3', probability: 0.6 },
        ],
      }),
    );
    const result = await decide(fetchImpl);
    expect(result).toEqual({ ok: true, answers: { p3: 0.6 }, inputTokens: 0 });
  });

  it('is unreadable when the answers are not a list or every question is refused', async () => {
    const notList = fakeDecisionApi(() => Response.json({ answers: { p1: { probability: 0.5 } } }));
    await expect(decide(notList.fetchImpl)).resolves.toEqual({ ok: false, reason: 'unreadable' });
    const refused = fakeDecisionApi(() => Response.json({ answers: [{ type: 'refusal', name: 'p1' }] }));
    await expect(decide(refused.fetchImpl, { p1: 'x' })).resolves.toEqual({ ok: false, reason: 'unreadable' });
    const notJson = fakeDecisionApi(() => new Response('not json'));
    await expect(decide(notJson.fetchImpl)).resolves.toEqual({ ok: false, reason: 'unreadable' });
  });

  it('maps 401 and 403 to key-refused, and 429 to rate-limited with Retry-After, without reading the body', async () => {
    for (const status of [401, 403]) {
      const { response, wasRead } = unreadErrorResponse(status);
      await expect(decide(fakeDecisionApi(() => response).fetchImpl)).resolves.toEqual({
        ok: false,
        reason: 'key-refused',
      });
      expect(wasRead()).toBe(false);
    }
    const limited = unreadErrorResponse(429, { 'retry-after': '3' });
    await expect(decide(fakeDecisionApi(() => limited.response).fetchImpl)).resolves.toEqual({
      ok: false,
      reason: 'rate-limited',
      retryAfterMs: 3000,
    });
    expect(limited.wasRead()).toBe(false);
    const malformed = unreadErrorResponse(400);
    await expect(decide(fakeDecisionApi(() => malformed.response).fetchImpl)).resolves.toEqual({
      ok: false,
      reason: 'unreadable',
    });
    expect(malformed.wasRead()).toBe(false);
  });

  it('reads a failed connection as unavailable and rethrows an abort', async () => {
    const offline = (async () => {
      throw new TypeError(`connect failed for Bearer ${KEY}`);
    }) as unknown as typeof fetch;
    const result = await decide(offline);
    expect(result).toEqual({ ok: false, reason: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain(KEY);
    const controller = new AbortController();
    const aborting = (async () => {
      controller.abort();
      throw Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' });
    }) as unknown as typeof fetch;
    await expect(
      openAiDecide(
        { apiKey: KEY, model: 'gpt-6-luna', fetchImpl: aborting },
        { state: 's', questions: { a: 'A' } },
        controller.signal,
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});
