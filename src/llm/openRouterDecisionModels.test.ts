/** unify-ai-provider task 5.4 (D7): OpenRouter's public decision model list. */
import { expect, it, vi } from 'vitest';
import {
  createOpenRouterDecisionModelCatalog,
  OPENROUTER_DECISION_MODELS_URL,
  parseOpenRouterDecisionModels,
} from './openRouterDecisionModels.js';

const jev = {
  id: '~typesafe/jev-latest',
  name: 'TypeSafe: Jev (latest)',
  architecture: { input_modalities: ['text'], output_modalities: ['decisions'] },
  endpoints: ['/api/alpha/decisions'],
};

it('reads the public decisions list', () => {
  expect(OPENROUTER_DECISION_MODELS_URL).toBe('https://openrouter.ai/api/v1/models?output_modalities=decisions');
});

it('keeps unique models that list the alpha decisions endpoint, and no chat model', () => {
  expect(parseOpenRouterDecisionModels({ data: {} })).toBeNull();
  expect(
    parseOpenRouterDecisionModels({
      data: [
        jev,
        { ...jev, name: 'Duplicate' },
        { ...jev, id: 'google/gemini-decision-1', name: 'Google: Gemini Decision 1' },
        { ...jev, id: 'z-ai/glm-5.3', name: 'Z.ai: GLM 5.3', endpoints: ['/api/v1/chat/completions'] },
        { ...jev, id: 'publisher/no-endpoints', endpoints: undefined },
        { ...jev, id: 'invalid model' },
        'junk',
      ],
    }),
  ).toEqual([
    { id: '~typesafe/jev-latest', name: 'TypeSafe: Jev (latest)', family: '~typesafe', deprecated: false },
    { id: 'google/gemini-decision-1', name: 'Google: Gemini Decision 1', family: 'google', deprecated: false },
  ]);
});

it('reads without authorization and caches only a successful response', async () => {
  const read = createOpenRouterDecisionModelCatalog();
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementation(async () => Response.json({ data: [jev] }));
  expect(await read({ fetchImpl })).toEqual({ status: 'unavailable' });
  const result = await read({ fetchImpl });
  expect(result).toMatchObject({ status: 'ok', models: [{ id: jev.id }] });
  expect(await read({ fetchImpl })).toEqual(result);
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  for (const [url, init] of fetchImpl.mock.calls) {
    expect(url).toBe(OPENROUTER_DECISION_MODELS_URL);
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  }
});
