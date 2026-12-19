import { describe, expect, it } from 'vitest';
import { matchingRoutes } from './matchingRoutes.js';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from './types/settings.js';
import type { AskBackendId } from './askBackends.js';

function on(backend: AskBackendId, edit: Partial<LlmSettings> = {}): LlmSettings {
  return { ...DEFAULT_LLM_SETTINGS, ...edit, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend } };
}

describe('matchingRoutes (simplify-ai-provider-settings D1)', () => {
  it('openrouter yields both stages', () => {
    expect(matchingRoutes(DEFAULT_LLM_SETTINGS, null)).toEqual({
      shortlist: { provider: 'openrouter', model: 'mongodb/rerank-2.5-lite' },
      classifier: { provider: 'openrouter', kind: 'decision', model: '~typesafe/jev-latest' },
    });
  });

  it('openrouter uses the saved shortlist model and the saved matching model with its kind', () => {
    const settings = on('openrouter', {
      shortlistModel: 'mongodb/rerank-3',
      matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, openrouter: { id: 'x/y', kind: 'chat' } },
    });
    expect(matchingRoutes(settings, null)).toEqual({
      shortlist: { provider: 'openrouter', model: 'mongodb/rerank-3' },
      classifier: { provider: 'openrouter', kind: 'chat', model: 'x/y' },
    });
  });

  it('claude yields one chat stage', () => {
    expect(matchingRoutes(on('anthropic'), null)).toEqual({
      shortlist: null,
      classifier: { provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' },
    });
  });

  it('openai yields one decision stage', () => {
    expect(matchingRoutes(on('openai'), null)).toEqual({
      shortlist: null,
      classifier: { provider: 'openai', kind: 'decision', model: 'gpt-6-luna' },
    });
  });

  it('llm api yields one decision stage with its saved model', () => {
    const settings = on('llmapi', {
      matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, llmapi: 'gemini-decision-1' },
    });
    expect(matchingRoutes(settings, null)).toEqual({
      shortlist: null,
      classifier: { provider: 'llmapi', kind: 'decision', model: 'gemini-decision-1' },
    });
    expect(matchingRoutes(on('llmapi'), null).classifier).toEqual({
      provider: 'llmapi',
      kind: 'decision',
      model: 'jev-latest',
    });
  });

  it('ollama uses the default', () => {
    expect(matchingRoutes(on('ollama'), 'qwen3:14b')).toEqual({
      shortlist: null,
      classifier: { provider: 'ollama', kind: 'chat', model: 'qwen3:14b' },
    });
  });

  it('ollama prefers the saved model over the default', () => {
    const settings = on('ollama', {
      matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, ollama: 'gemma4:12b' },
    });
    expect(matchingRoutes(settings, 'qwen3:14b').classifier).toEqual({
      provider: 'ollama',
      kind: 'chat',
      model: 'gemma4:12b',
    });
  });

  it('ollama without models', () => {
    expect(matchingRoutes(on('ollama'), null)).toEqual({ shortlist: null, classifier: null });
  });
});
