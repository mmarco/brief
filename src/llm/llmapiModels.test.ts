import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  LLMAPI_MODELS_CACHE_MS,
  LLMAPI_MODELS_URL,
  parseDecisionModels,
  parseModels,
  readLlmapiDecisionModels,
  readLlmapiModels,
  resetLlmapiModelsCache,
} from './llmapiModels.js';

/** A trimmed copy of the real public list (2026-09-25). */
const SAMPLE: unknown = JSON.parse(readFileSync(join(__dirname, '__fixtures__/llmapi-models-sample.json'), 'utf-8'));

function server(respond: () => Response | Promise<Response>) {
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    return respond();
  }) as unknown as typeof fetch;
  return { fetchImpl, requests };
}

beforeEach(() => resetLlmapiModelsCache());

describe('parseModels', () => {
  it('keeps active text models with a tools+streaming upstream, and drops everything else', () => {
    const models = parseModels(SAMPLE)!;
    const ids = models.map((m) => m.id);
    expect(ids).toEqual([
      'gemini-3.8-flash',
      'gpt-6-sol',
      'claude-sonnet-5',
      'gpt-5.5',
      'deepseek/deepseek-v4.1-flash',
      'gpt-5.2-codex',
    ]);
    // Embedding, image and video models, a deactivated model (o3) and a text model no upstream can use with tools.
    for (const gone of [
      'cohere.embed-multilingual-v3',
      'qwen-image-plus',
      'seedance-v1.5-pro-i2v',
      'o3',
      'gpt-4o-mini-search-preview',
    ])
      expect(ids).not.toContain(gone);
    expect(models[0]).toEqual({
      id: 'gemini-3.8-flash',
      name: 'Gemini 3.8 Flash',
      family: 'gemini-flash',
      deprecated: false,
      reasoningLevels: [],
    });
    expect(models.find((m) => m.id === 'gpt-5.2-codex')?.deprecated).toBe(true);
  });

  it('caps strings, falls back on missing labels, skips duplicates and junk entries', () => {
    const provider = [{ tools: true, streaming: true }];
    const text = { output_modalities: ['text'] };
    const models = parseModels({
      data: [
        { id: 'a'.repeat(257), architecture: text, providers: provider },
        { id: ' x ', name: 'n'.repeat(300), architecture: text, providers: provider },
        { id: 'x', name: 'Again', architecture: text, providers: provider },
        { id: 'y', name: '  ', family: 7, architecture: text, providers: provider },
        { id: 'z', architecture: { output_modalities: ['text', 'image'] }, providers: provider },
        {
          id: 'w',
          architecture: text,
          providers: [
            { tools: true, streaming: false },
            { tools: false, streaming: true },
          ],
        },
        'nonsense',
        null,
      ],
    })!;
    expect(models).toEqual([
      { id: 'x', name: 'n'.repeat(128), family: 'Other', deprecated: false, reasoningLevels: [] },
      { id: 'y', name: 'y', family: 'Other', deprecated: false, reasoningLevels: [] },
    ]);
  });

  it('keeps the known reasoning efforts a model lists, in the gateway order, and drops unknown or malformed ones (benchmark-fast-ask-models D3)', () => {
    const entry = (id: string, reasoning_levels: unknown) => ({
      id,
      name: id,
      family: 'f',
      architecture: { output_modalities: ['text'] },
      providers: [{ tools: true, streaming: true }],
      reasoning_levels,
    });
    const models = parseModels({
      data: [
        entry('a', ['none', 'low', 'medium', 'xhigh']),
        entry('b', ['low', 'turbo', 7, 'low', null, 'max']),
        entry('c', 'high'),
        entry('d', undefined),
        entry('e', []),
      ],
    })!;
    expect(Object.fromEntries(models.map((m) => [m.id, m.reasoningLevels]))).toEqual({
      a: ['none', 'low', 'medium', 'xhigh'],
      b: ['low', 'max'],
      c: [],
      d: [],
      e: [],
    });
  });

  it('reads anything that is not a list as no list', () => {
    expect(parseModels(null)).toBeNull();
    expect(parseModels({ data: {} })).toBeNull();
    expect(parseModels([])).toBeNull();
  });
});

describe('readLlmapiModels', () => {
  it('reads the public list without a key, refusing redirects, and caches it for an hour', async () => {
    const { fetchImpl, requests } = server(() => new Response(JSON.stringify(SAMPLE)));
    let t = 1_000;
    const first = await readLlmapiModels({ fetchImpl, now: () => t });
    expect(first.status).toBe('ok');
    expect(requests[0]!.url).toBe(LLMAPI_MODELS_URL);
    expect(requests[0]!.init?.redirect).toBe('error');
    expect(JSON.stringify(requests[0]!.init?.headers ?? {}).toLowerCase()).not.toContain('authorization');
    t += LLMAPI_MODELS_CACHE_MS - 1;
    expect(await readLlmapiModels({ fetchImpl, now: () => t })).toEqual(first);
    expect(requests).toHaveLength(1);
    t += 2;
    await readLlmapiModels({ fetchImpl, now: () => t });
    expect(requests).toHaveLength(2);
  });

  it('reads a timeout, an error status, non-JSON and a non-list as unavailable, and does not cache a failure', async () => {
    const replies: Array<() => Response | Promise<Response>> = [
      () => new Response('{}', { status: 500 }),
      () => new Response('<html>'),
      () => new Response(JSON.stringify({ data: 'nope' })),
      () => {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
      },
    ];
    for (const reply of replies)
      expect(await readLlmapiModels({ fetchImpl: server(reply).fetchImpl })).toEqual({ status: 'unavailable' });
    const { fetchImpl, requests } = server(() => new Response(JSON.stringify(SAMPLE)));
    expect((await readLlmapiModels({ fetchImpl })).status).toBe('ok');
    expect(requests).toHaveLength(1);
  });

  it('gives up after its deadline', async () => {
    const fetchImpl = ((_u: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('aborted'), { name: 'TimeoutError' })),
        );
      })) as unknown as typeof fetch;
    expect(await readLlmapiModels({ fetchImpl, deadlineMs: 10 })).toEqual({ status: 'unavailable' });
  });
});

describe('LLM API decision models (unify-ai-provider D7)', () => {
  const jev = {
    id: 'jev-latest',
    name: 'Jev (latest)',
    family: 'jev',
    kind: 'decision',
    architecture: { input_modalities: ['text'], output_modalities: ['decision'] },
    providers: [{ providerId: 'typesafe', tools: false, streaming: false }],
  };
  const list = {
    data: [
      jev,
      { ...jev, id: 'gemini-decision-1', name: 'Gemini Decision 1', family: 'gemini', deprecated_at: '2026-11-01' },
      { ...jev, id: 'jev-1.0', deactivated_at: '2026-10-01' },
      { ...jev, id: 'jev-latest', name: 'Duplicate' },
      ...(SAMPLE as { data: unknown[] }).data,
    ],
  };

  it('keeps only active decision models, and no chat model', () => {
    expect(parseDecisionModels(list)).toEqual([
      { id: 'jev-latest', name: 'Jev (latest)', family: 'jev', deprecated: false },
      { id: 'gemini-decision-1', name: 'Gemini Decision 1', family: 'gemini', deprecated: true },
    ]);
    expect(parseDecisionModels({ data: 'nope' })).toBeNull();
    expect(parseModels(list)?.map((m) => m.id)).not.toContain('jev-latest');
  });

  it('shares one cached read of the public list with the Ask models', async () => {
    const { fetchImpl, requests } = server(() => new Response(JSON.stringify(list)));
    const decisions = await readLlmapiDecisionModels({ fetchImpl });
    expect(decisions).toMatchObject({ status: 'ok', models: [{ id: 'jev-latest' }, { id: 'gemini-decision-1' }] });
    const ask = await readLlmapiModels({ fetchImpl });
    expect(ask.status).toBe('ok');
    if (ask.status === 'ok') {
      expect(ask.models.map((m) => m.id)).not.toContain('jev-latest');
      expect(ask.models[0]).not.toHaveProperty('use');
    }
    if (decisions.status === 'ok') expect(decisions.models[0]).not.toHaveProperty('use');
    expect(requests).toHaveLength(1);
  });

  it('reads as unavailable when the list cannot be read', async () => {
    const { fetchImpl } = server(() => new Response('{}', { status: 503 }));
    expect(await readLlmapiDecisionModels({ fetchImpl })).toEqual({ status: 'unavailable' });
  });
});
