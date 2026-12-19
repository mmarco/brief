import { describe, expect, it } from 'vitest';
import { DEFAULT_ANTHROPIC_MODEL, DEFAULT_LLMAPI_EFFORT, DEFAULT_LLMAPI_MODEL } from '../shared/web/types.js';
import {
  DEFAULT_T1_MODEL,
  OLLAMA_NO_MODEL,
  askBackendKeyPresent,
  resolveAskRoute,
  type LlmRoute,
  type RouterEnv,
} from './askRoute.js';

const key: RouterEnv = { ANTHROPIC_API_KEY: 'sk' };
const llmapiKey: RouterEnv = { LLMAPI_API_KEY: 'lk' };

/** A route the resolver accepted; fails the test when the selected backend was refused. */
function route(...args: Parameters<typeof resolveAskRoute>): LlmRoute {
  const result = resolveAskRoute(...args);
  if (!result.ready) throw new Error(`refused: ${result.missingKey}`);
  return result.route;
}

describe('resolveAskRoute', () => {
  it('uses the OpenRouter model slug and requires its own environment key', () => {
    expect(resolveAskRoute('openrouter', null, { ...key, ...llmapiKey, OPENROUTER_API_KEY: '  ' })).toEqual({
      ready: false,
      backend: 'openrouter',
      missingKey: 'OPENROUTER_API_KEY',
    });
    const env = { OPENROUTER_API_KEY: 'test-key' };
    expect(route('openrouter', null, env)).toEqual({
      backend: 'openrouter',
      tier: 1,
      modelId: 'nvidia/nemotron-3.5-lightning:free',
      downgradeReason: null,
      reasoningEffort: null,
    });
    expect(route('openrouter', 'anthropic/claude-opus-5.5', env).modelId).toBe('anthropic/claude-opus-5.5');
  });

  it('runs OpenAI on Tier 1 with the saved model or gpt-6-sol, and refuses it without ITS key (unify-ai-provider)', () => {
    expect(
      resolveAskRoute('openai', null, { ...key, ...llmapiKey, OPENROUTER_API_KEY: 'or', OPENAI_API_KEY: ' ' }),
    ).toEqual({
      ready: false,
      backend: 'openai',
      missingKey: 'OPENAI_API_KEY',
    });
    const env = { OPENAI_API_KEY: 'test-key' };
    // The provider adds the default model's effort itself (src/llm/providers/openai.ts).
    expect(route('openai', null, env)).toEqual({
      backend: 'openai',
      tier: 1,
      modelId: 'gpt-6-sol',
      downgradeReason: null,
      reasoningEffort: null,
    });
    expect(route('openai', 'gpt-6-luna', env, 'high').modelId).toBe('gpt-6-luna');
    expect(route('openai', 'gpt-6-luna', env, 'high').reasoningEffort).toBeNull();
    expect(askBackendKeyPresent('openai', env)).toBe(true);
  });

  it('runs Claude on Tier 1 with the Claude 5 default (D54)', () => {
    expect(route('anthropic', null, key)).toEqual({
      backend: 'anthropic',
      tier: 1,
      modelId: 'claude-sonnet-5',
      downgradeReason: null,
      reasoningEffort: null,
    });
    expect(DEFAULT_T1_MODEL).toBe('claude-sonnet-5');
    // refine-contact-ask-presentation D5: the window names the same default the route runs.
    expect(DEFAULT_T1_MODEL).toBe(DEFAULT_ANTHROPIC_MODEL);
  });

  // Value: protects=ask-backends "Ollama model lists" / "No saved model" (D4); fails_when=Ollama needs a key, a saved
  // model loses to the newest one, or an empty list routes to some other model; seam=resolveAskRoute
  it('ask route picks the saved or newest ollama model', () => {
    expect(route('ollama', 'llama3.1:8b', {}, null, 'qwen3:14b')).toEqual({
      backend: 'ollama',
      tier: 0,
      modelId: 'llama3.1:8b',
      downgradeReason: null,
      reasoningEffort: null,
    });
    expect(route('ollama', null, {}, null, 'qwen3:14b')).toEqual({
      backend: 'ollama',
      tier: 0,
      modelId: 'qwen3:14b',
      downgradeReason: null,
      reasoningEffort: null,
    });
    // No saved model and nothing installed: the route stays on Ollama, and its provider fails naming Settings.
    expect(route('ollama', null, {}, null, null).modelId).toBe(OLLAMA_NO_MODEL);
    expect(route('ollama', null, {}).modelId).toBe(OLLAMA_NO_MODEL);
  });

  it('refuses Claude without its key, never routing locally (REV-24)', () => {
    for (const env of [{}, { ANTHROPIC_API_KEY: '' }] as RouterEnv[])
      expect(resolveAskRoute('anthropic', 'claude-opus-5', env)).toEqual({
        ready: false,
        backend: 'anthropic',
        missingKey: 'ANTHROPIC_API_KEY',
      });
  });

  it('a whitespace key is not missing (the provider then reports it)', () => {
    expect(route('anthropic', null, { ANTHROPIC_API_KEY: ' ' }).backend).toBe('anthropic');
  });

  it('has no personal gate: BRIEF_LLM_PERSONAL_LOCAL changes nothing (mcp-tool-ask)', () => {
    const env = { ...key, BRIEF_LLM_PERSONAL_LOCAL: '1' } as RouterEnv;
    expect(route('anthropic', null, env)).toEqual({
      backend: 'anthropic',
      tier: 1,
      modelId: 'claude-sonnet-5',
      downgradeReason: null,
      reasoningEffort: null,
    });
    expect(route('llmapi', null, { ...llmapiKey, BRIEF_LLM_PERSONAL_LOCAL: '1' } as RouterEnv).tier).toBe(1);
  });

  it('has no env tier ceiling: a stale BRIEF_LLM_TIER caps nothing (D67)', () => {
    const env = { ...key, BRIEF_LLM_TIER: '0' } as RouterEnv;
    expect(route('anthropic', null, env).tier).toBe(1);
  });

  it('uses the saved model, then the env override, then the default', () => {
    expect(route('anthropic', 'claude-opus-5', { ...key, BRIEF_LLM_MODEL_T1: 'claude-haiku-4-5' }).modelId).toBe(
      'claude-opus-5',
    );
    expect(route('anthropic', null, { ...key, BRIEF_LLM_MODEL_T1: 'claude-haiku-4-5' }).modelId).toBe(
      'claude-haiku-4-5',
    );
    expect(route('ollama', null, { BRIEF_LLM_MODEL_T0: 'gemma3:27b' }, null, 'qwen3:14b').modelId).toBe('gemma3:27b');
  });
});

describe('resolveAskRoute: LLM API (add-llmapi-ask-backend)', () => {
  it('runs on Tier 1 with the saved model, then BRIEF_LLM_MODEL_LLMAPI, then the shipped default pair', () => {
    expect(route('llmapi', 'gemini-3.8-flash', { ...llmapiKey, BRIEF_LLM_MODEL_LLMAPI: 'claude-sonnet-5' })).toEqual({
      backend: 'llmapi',
      tier: 1,
      modelId: 'gemini-3.8-flash',
      downgradeReason: null,
      reasoningEffort: null,
    });
    expect(route('llmapi', null, { ...llmapiKey, BRIEF_LLM_MODEL_LLMAPI: 'claude-sonnet-5' }).modelId).toBe(
      'claude-sonnet-5',
    );
    expect(route('llmapi', null, llmapiKey).modelId).toBe(DEFAULT_LLMAPI_MODEL);
    expect(route('llmapi', null, llmapiKey).reasoningEffort).toBe(DEFAULT_LLMAPI_EFFORT);
    // The Claude override does not leak into the gateway's default.
    expect(route('llmapi', null, { ...llmapiKey, BRIEF_LLM_MODEL_T1: 'claude-haiku-4-5' }).modelId).toBe(
      DEFAULT_LLMAPI_MODEL,
    );
  });

  it('refuses LLM API without ITS key, even when the Anthropic key is set (REV-24)', () => {
    const refused = { ready: false, backend: 'llmapi', missingKey: 'LLMAPI_API_KEY' };
    expect(resolveAskRoute('llmapi', 'gpt-6-sol', key)).toEqual(refused);
    expect(resolveAskRoute('llmapi', null, { ...key, LLMAPI_API_KEY: '' })).toEqual(refused);
    // Nor does the gateway's key stand in for Anthropic's.
    expect(resolveAskRoute('anthropic', null, llmapiKey)).toEqual({
      ready: false,
      backend: 'anthropic',
      missingKey: 'ANTHROPIC_API_KEY',
    });
  });

  it('has no env tier ceiling for the gateway either (D67)', () => {
    expect(route('llmapi', null, { ...llmapiKey, BRIEF_LLM_TIER: '0' } as RouterEnv).tier).toBe(1);
  });
});

describe('LLM API reasoning effort (benchmark-fast-ask-models D3)', () => {
  const llmapi = { LLMAPI_API_KEY: 'k' };
  it('sends the saved effort for a saved model, and none when the model has no saved effort', () => {
    expect(route('llmapi', 'gpt-6-luna', llmapi, 'none').reasoningEffort).toBe('none');
    expect(
      route('llmapi', 'gpt-6-luna', { ...llmapi, BRIEF_LLM_EFFORT_LLMAPI: 'high' }, null).reasoningEffort,
    ).toBeNull();
  });
  it('gives the default model its env effort, then the shipped default effort', () => {
    expect(route('llmapi', null, { ...llmapi, BRIEF_LLM_EFFORT_LLMAPI: 'minimal' }).reasoningEffort).toBe('minimal');
    expect(route('llmapi', null, llmapi).reasoningEffort).toBe(DEFAULT_LLMAPI_EFFORT);
    expect(route('llmapi', null, llmapi, 'low').reasoningEffort).toBe('low');
  });
  it('gives the shipped default model its effort when it is chosen by name, since a GPT-6 model calls no tools without one', () => {
    expect(route('llmapi', DEFAULT_LLMAPI_MODEL, llmapi).reasoningEffort).toBe(DEFAULT_LLMAPI_EFFORT);
    expect(route('llmapi', DEFAULT_LLMAPI_MODEL, { ...llmapi, BRIEF_LLM_EFFORT_LLMAPI: 'high' }).reasoningEffort).toBe(
      DEFAULT_LLMAPI_EFFORT,
    );
    expect(route('llmapi', null, { ...llmapi, BRIEF_LLM_MODEL_LLMAPI: DEFAULT_LLMAPI_MODEL }).reasoningEffort).toBe(
      DEFAULT_LLMAPI_EFFORT,
    );
    expect(route('llmapi', DEFAULT_LLMAPI_MODEL, llmapi, 'low').reasoningEffort).toBe('low');
  });
  it('never pairs the shipped default effort with an env-chosen model, and ignores an unknown env effort', () => {
    expect(route('llmapi', null, { ...llmapi, BRIEF_LLM_MODEL_LLMAPI: 'qwen3.7-max' }).reasoningEffort).toBeNull();
    expect(
      route('llmapi', null, {
        ...llmapi,
        BRIEF_LLM_MODEL_LLMAPI: 'qwen3.7-max',
        BRIEF_LLM_EFFORT_LLMAPI: 'low',
      }).reasoningEffort,
    ).toBe('low');
    expect(
      route('llmapi', null, { ...llmapi, BRIEF_LLM_MODEL_LLMAPI: 'x', BRIEF_LLM_EFFORT_LLMAPI: 'turbo' })
        .reasoningEffort,
    ).toBeNull();
  });
  it('never gives Claude or Ollama an effort, and a refused LLM API carries none', () => {
    expect(route('anthropic', null, { ANTHROPIC_API_KEY: 'k' }, 'low').reasoningEffort).toBeNull();
    expect(route('ollama', null, {}, 'low').reasoningEffort).toBeNull();
    expect(resolveAskRoute('llmapi', 'gpt-6-luna', {}, 'none')).toEqual({
      ready: false,
      backend: 'llmapi',
      missingKey: 'LLMAPI_API_KEY',
    });
  });
});

describe('no missing-key downgrade (complete-uat-ws06-ask-sessions, REV-24)', () => {
  const envs: RouterEnv[] = [
    {},
    key,
    llmapiKey,
    { ...key, ...llmapiKey },
    { ANTHROPIC_API_KEY: '', LLMAPI_API_KEY: '' },
  ];
  it('the resolver never returns a no-key downgrade', () => {
    for (const env of envs)
      for (const backend of ['anthropic', 'llmapi', 'ollama'] as const) {
        const result = resolveAskRoute(backend, null, env);
        if (result.ready) {
          expect(result.route.backend).toBe(backend);
          expect(result.route.downgradeReason).toBeNull();
        } else expect(result.backend).toBe(backend);
      }
  });
  it('askBackendKeyPresent agrees with routing', () => {
    for (const env of envs)
      for (const backend of ['anthropic', 'llmapi'] as const)
        expect(askBackendKeyPresent(backend, env)).toBe(resolveAskRoute(backend, null, env).ready);
  });
});
