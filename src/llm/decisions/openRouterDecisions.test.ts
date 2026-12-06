/** unify-ai-provider task 5.2 (D4): the OpenRouter decision client against the recorded response shape. */
import { describe, expect, it } from 'vitest';
import fixture from './__fixtures__/openrouter-decisions.json';
import { openRouterDecide } from './openRouterDecisions.js';
import { fakeDecisionApi, unreadErrorResponse } from './testing.js';

const KEY = 'synthetic-openrouter-decisions-key';
const MODEL = '~typesafe/jev-latest';
const signal = () => new AbortController().signal;
const questions = { p1: 'Ship the Q1 plan', p2: 'Hire a designer', p3: 'Plan the offsite' };
const decide = (fetchImpl: typeof fetch, q: Record<string, string> = questions) =>
  openRouterDecide(
    { apiKey: KEY, model: MODEL, fetchImpl },
    { state: 'Can you send the Q1 plan?', questions: q },
    signal(),
  );

describe('openRouterDecide', () => {
  it('posts the noul envelope to the fixed alpha decisions route with the Bearer key and no redirect', async () => {
    const { fetchImpl, requests } = fakeDecisionApi(() => Response.json(fixture));
    await decide(fetchImpl);
    const req = requests[0]!;
    expect(req.url).toBe('https://openrouter.ai/api/alpha/decisions');
    expect(req.method).toBe('POST');
    expect(req.redirect).toBe('error');
    expect(req.headers).toEqual({ 'content-type': 'application/json', authorization: `Bearer ${KEY}` });
    expect(req.body).toEqual({
      model: MODEL,
      state: 'Can you send the Q1 plan?',
      questions: {
        p1: {
          type: 'noul',
          instructions:
            'Does acting on this inbox message move this priority of the reader forward: "Ship the Q1 plan"',
          criteria: {
            true: 'The message asks for, decides or reports something that directly advances this priority.',
            false: 'The message is unrelated to this priority, or it only shares a word or a topic with it.',
          },
        },
        p2: expect.objectContaining({ type: 'noul' }),
        p3: expect.objectContaining({ type: 'noul' }),
      },
    });
  });

  it('maps answers[id].noul by id, leaves a refused id out, and reads the input tokens', async () => {
    const { fetchImpl } = fakeDecisionApi(() => Response.json(fixture));
    await expect(decide(fetchImpl)).resolves.toEqual({ ok: true, answers: { p1: 0.91, p2: 0.04 }, inputTokens: 812 });
  });

  it('is unreadable when every question is refused', async () => {
    const { fetchImpl } = fakeDecisionApi(() => Response.json({ answers: { p1: { type: 'refusal' } } }));
    await expect(decide(fetchImpl, { p1: 'x' })).resolves.toEqual({ ok: false, reason: 'unreadable' });
  });

  it('maps 401 and 403 to key-refused, and 429 to rate-limited with Retry-After, without reading the body', async () => {
    for (const status of [401, 403]) {
      const { response, wasRead } = unreadErrorResponse(status);
      const { fetchImpl } = fakeDecisionApi(() => response);
      await expect(decide(fetchImpl)).resolves.toEqual({ ok: false, reason: 'key-refused' });
      expect(wasRead()).toBe(false);
    }
    const limited = unreadErrorResponse(429, { 'retry-after': '7' });
    await expect(decide(fakeDecisionApi(() => limited.response).fetchImpl)).resolves.toEqual({
      ok: false,
      reason: 'rate-limited',
      retryAfterMs: 7000,
    });
    expect(limited.wasRead()).toBe(false);
    const bare = unreadErrorResponse(429);
    await expect(decide(fakeDecisionApi(() => bare.response).fetchImpl)).resolves.toEqual({
      ok: false,
      reason: 'rate-limited',
    });
    const failed = unreadErrorResponse(502);
    await expect(decide(fakeDecisionApi(() => failed.response).fetchImpl)).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(failed.wasRead()).toBe(false);
  });

  it('never returns the key, even when the provider echoes it', async () => {
    const { fetchImpl } = fakeDecisionApi(() =>
      Response.json({ answers: { p1: { type: 'noul', noul: 0.5, note: KEY } }, model: KEY }),
    );
    const result = await decide(fetchImpl, { p1: 'x' });
    expect(result).toEqual({ ok: true, answers: { p1: 0.5 }, inputTokens: 0 });
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it('refuses more than 20 questions before any request', async () => {
    const { fetchImpl, requests } = fakeDecisionApi(() => Response.json(fixture));
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, 'x']));
    await expect(decide(fetchImpl, many)).rejects.toThrow(/20/);
    expect(requests).toHaveLength(0);
  });
});
