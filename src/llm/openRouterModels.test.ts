import { expect, it, vi } from 'vitest';
import {
  createOpenRouterModelCatalog,
  createOpenRouterStructuredModelCatalog,
  OPENROUTER_MODELS_URL,
  OPENROUTER_STRUCTURED_MODELS_URL,
  parseOpenRouterModels,
} from './openRouterModels.js';

const glm = {
  id: 'z-ai/glm-5.3',
  name: 'Z.ai: GLM 5.3',
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  supported_parameters: ['tools', 'reasoning'],
};

it('keeps unique text models with tools and groups them by publisher', () => {
  expect(parseOpenRouterModels({ data: {} })).toBeNull();
  expect(
    parseOpenRouterModels({
      data: [
        glm,
        { ...glm, name: 'Duplicate' },
        { ...glm, id: 'publisher/image', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
        { ...glm, id: 'publisher/without-tools', supported_parameters: ['max_tokens'] },
        {
          ...glm,
          id: 'publisher/no-text-input',
          architecture: { input_modalities: ['audio'], output_modalities: ['text'] },
        },
        { ...glm, id: 'invalid model' },
      ],
    }),
  ).toEqual([{ id: 'z-ai/glm-5.3', name: 'Z.ai: GLM 5.3', family: 'z-ai', deprecated: false }]);
});

it('uses the public catalog without authorization and caches only a successful response', async () => {
  const read = createOpenRouterModelCatalog();
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockImplementation(async (url) =>
      url === OPENROUTER_MODELS_URL ? Response.json({ data: [glm] }) : Response.json({ data: [] }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect(await read({ fetchImpl })).toEqual({ status: 'unavailable' });
  const result = await read({ fetchImpl });
  expect(result).toMatchObject({ status: 'ok', models: [{ id: glm.id }] });
  expect(await read({ fetchImpl })).toEqual(result);
  expect(fetchImpl).toHaveBeenCalledTimes(3);
  for (const [, init] of fetchImpl.mock.calls) {
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
  }
});

it('adds a Cerebras route only for eligible models in the provider catalog', async () => {
  const read = createOpenRouterModelCatalog();
  const gpt = { ...glm, id: 'openai/gpt-oss-120b', name: 'GPT-OSS 120B' };
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    const provider = new URL(String(url)).searchParams.get('providers');
    return Response.json({
      data:
        provider === 'cerebras' ? [gpt, { ...gpt, id: 'example/without-tools', supported_parameters: [] }] : [glm, gpt],
    });
  });
  expect(await read({ fetchImpl })).toMatchObject({
    status: 'ok',
    models: [
      { id: glm.id, family: 'z-ai' },
      { id: gpt.id, family: 'openai' },
      { id: 'openai/gpt-oss-120b@cerebras', family: 'Cerebras', name: gpt.name },
    ],
  });
});

it('keeps automatic routes available when the Cerebras catalog fails, then retries that catalog', async () => {
  const read = createOpenRouterModelCatalog();
  const gpt = { ...glm, id: 'openai/gpt-oss-120b' };
  const fetchImpl = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [glm] }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ data: [gpt] }));
  expect(await read({ fetchImpl })).toMatchObject({ status: 'ok', models: [{ id: glm.id }] });
  expect(await read({ fetchImpl })).toMatchObject({
    status: 'ok',
    models: [{ id: glm.id }, { id: 'openai/gpt-oss-120b@cerebras' }],
  });
  expect(fetchImpl).toHaveBeenCalledTimes(3);
});

it('lists only OpenRouter text models that advertise structured outputs, including models without tools', async () => {
  const read = createOpenRouterStructuredModelCatalog();
  const structured = { ...glm, id: 'anthropic/claude-sonnet-5', supported_parameters: ['structured_outputs'] };
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ data: [glm, structured] }));
  expect(await read({ fetchImpl })).toEqual({
    status: 'ok',
    models: [{ id: structured.id, name: structured.name, family: 'anthropic', deprecated: false }],
  });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
  expect(String(fetchImpl.mock.calls[0]?.[0])).toBe(OPENROUTER_STRUCTURED_MODELS_URL);
  expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).has('authorization')).toBe(false);
});
