import { describe, expect, it } from 'vitest';
import {
  DECISION_PROVIDER_IDS,
  DEFAULT_DECISION_MODELS,
  OPENAI_DECISION_MODELS,
  decisionModelOf,
  decisionProviderOf,
  providerHasDecisions,
} from './decisionProviders';

describe('decision providers (unify-ai-provider D3)', () => {
  it('lists the three providers that serve decision models', () => {
    expect(DECISION_PROVIDER_IDS).toEqual(['llmapi', 'openrouter', 'openai']);
  });

  it('gives each decision provider its default decision model', () => {
    expect(DEFAULT_DECISION_MODELS).toEqual({
      llmapi: 'jev-latest',
      openrouter: '~typesafe/jev-latest',
      openai: 'gpt-6-luna',
    });
    expect(OPENAI_DECISION_MODELS).toEqual(['gpt-6-luna']);
  });

  it('has no decision provider for Anthropic and Bonsai', () => {
    expect(decisionProviderOf('anthropic')).toBeNull();
    expect(decisionProviderOf('llamacpp')).toBeNull();
    expect(providerHasDecisions('anthropic')).toBe(false);
    expect(providerHasDecisions('llamacpp')).toBe(false);
  });

  it('maps each decision provider to itself', () => {
    for (const id of DECISION_PROVIDER_IDS) {
      expect(decisionProviderOf(id)).toBe(id);
      expect(providerHasDecisions(id)).toBe(true);
    }
  });

  it('uses the saved decision model, or the default when none is saved', () => {
    const saved = { llmapi: 'gemini-decision-1', openrouter: null, openai: null };
    expect(decisionModelOf('llmapi', saved)).toBe('gemini-decision-1');
    expect(decisionModelOf('openrouter', saved)).toBe('~typesafe/jev-latest');
    expect(decisionModelOf('openai', saved)).toBe('gpt-6-luna');
  });
});
