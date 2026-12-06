/** unify-ai-provider task 5.4 (D7): the OpenAI account's model list, read in main with the usable key. */
import { describe, expect, it, vi } from 'vitest';
import { createOpenAiModels, OPENAI_MODELS_URL } from './openAiModels.js';

const KEY = 'synthetic-openai-models-key';
/** A recorded-style `GET /v1/models` reply: ids only, as OpenAI lists them. */
const account = (ids: string[]) =>
  Response.json({ object: 'list', data: ids.map((id) => ({ id, object: 'model', created: 1, owned_by: 'openai' })) });

const ACCOUNT_IDS = [
  'gpt-6-sol',
  'gpt-6-luna',
  'o5-mini',
  'o5',
  'text-embedding-3-large',
  'gpt-image-2',
  'gpt-6-sol-realtime',
  'gpt-6-sol-audio-preview',
  'gpt-6-sol-transcribe',
  'gpt-6-tts',
  'gpt-6-sol-search-preview',
  'omni-moderation-latest',
  'gpt-6-luna-decisions',
  'dall-e-3',
  'whisper-1',
  'babbage-002',
];

describe('createOpenAiModels', () => {
  it('reads the account list with the Bearer key, no redirect and a deadline', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => account(ACCOUNT_IDS));
    const models = createOpenAiModels({ apiKey: () => KEY, fetchImpl });
    await models.askModels();
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(OPENAI_MODELS_URL);
    expect(OPENAI_MODELS_URL).toBe('https://api.openai.com/v1/models');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' });
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${KEY}`);
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('offers only GPT and o chat models for Ask', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => account(ACCOUNT_IDS));
    const list = await createOpenAiModels({ apiKey: () => KEY, fetchImpl }).askModels();
    expect(list.status).toBe('ok');
    if (list.status !== 'ok') return;
    expect(list.models.map((m) => m.id)).toEqual(['gpt-6-sol', 'gpt-6-luna', 'o5-mini', 'o5']);
    expect(list.models[0]).toEqual({ id: 'gpt-6-sol', name: 'gpt-6-sol', family: 'GPT', deprecated: false });
    expect(list.models[2]).toMatchObject({ family: 'o-series' });
  });

  it('offers the known decision models that the account holds, and none when it holds none', async () => {
    const withLuna = createOpenAiModels({ apiKey: () => KEY, fetchImpl: async () => account(ACCOUNT_IDS) });
    expect(await withLuna.decisionModels()).toEqual({
      status: 'ok',
      models: [{ id: 'gpt-6-luna', name: 'gpt-6-luna', family: 'GPT', deprecated: false }],
    });
    const without = createOpenAiModels({ apiKey: () => KEY, fetchImpl: async () => account(['gpt-6-sol']) });
    expect(await without.decisionModels()).toEqual({ status: 'ok', models: [] });
  });

  it('is unavailable without a usable key, and sends nothing', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    for (const apiKey of [undefined, '', '  ']) {
      const models = createOpenAiModels({ apiKey: () => apiKey, fetchImpl });
      expect(await models.askModels()).toEqual({ status: 'unavailable' });
      expect(await models.decisionModels()).toEqual({ status: 'unavailable' });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('is unavailable on a refused key, an error status, non-JSON or a timeout, and caches no failure', async () => {
    const replies: Array<() => Response> = [
      () => new Response(null, { status: 401 }),
      () => new Response(null, { status: 500 }),
      () => new Response('<html>'),
      () => Response.json({ data: 'nope' }),
      () => {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      },
    ];
    for (const reply of replies) {
      const models = createOpenAiModels({ apiKey: () => KEY, fetchImpl: async () => reply() });
      expect(await models.askModels()).toEqual({ status: 'unavailable' });
    }
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockImplementation(async () => account(ACCOUNT_IDS));
    const models = createOpenAiModels({ apiKey: () => KEY, fetchImpl });
    expect(await models.askModels()).toEqual({ status: 'unavailable' });
    expect((await models.askModels()).status).toBe('ok');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('caches one read for both lists, and reads again after reset or with another key', async () => {
    let key = KEY;
    let t = 0;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => account(ACCOUNT_IDS));
    const models = createOpenAiModels({ apiKey: () => key, fetchImpl, now: () => t });
    await models.askModels();
    await models.decisionModels();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    models.reset();
    await models.askModels();
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    key = 'another-synthetic-key';
    await models.askModels();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    t += 60 * 60 * 1000 + 1;
    await models.askModels();
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('never returns the key', async () => {
    const models = createOpenAiModels({
      apiKey: () => KEY,
      fetchImpl: async () => Response.json({ data: [{ id: 'gpt-6-sol', owned_by: KEY }] }),
    });
    expect(JSON.stringify(await models.askModels())).not.toContain(KEY);
  });
});
