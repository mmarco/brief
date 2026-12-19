/**
 * The AI providers that serve decision models (unify-ai-provider D3), shared by main and the renderer so Settings'
 * note and the matcher's `unavailable` state agree.
 *
 *   llmapi      POST https://api.llmapi.ai/v1/systemone        models: public /v1/models, kind "decision"
 *   openrouter  POST https://openrouter.ai/api/alpha/decisions models: public /api/v1/models?output_modalities=decisions
 *   openai      POST https://api.openai.com/v1/decisions        models: OPENAI_DECISION_MODELS present in the account
 *
 * Anthropic and Ollama serve no decisions endpoint: matching on them uses structured chat (simplify-ai-provider-settings
 * D3).
 */
import type { AskBackendId } from './askBackends';

export const DECISION_PROVIDER_IDS = ['llmapi', 'openrouter', 'openai'] as const;
export type DecisionProviderId = (typeof DECISION_PROVIDER_IDS)[number];

/** The decision model each provider uses when the user saved none. */
export const DEFAULT_DECISION_MODELS: Record<DecisionProviderId, string> = {
  llmapi: 'jev-latest',
  openrouter: '~typesafe/jev-latest',
  openai: 'gpt-6-luna',
};

/**
 * OpenAI's model list does not flag decision support, and `/v1/decisions` documents its supported models: Brief keeps
 * that list here and offers a model only when the account's `/v1/models` holds it.
 */
export const OPENAI_DECISION_MODELS: readonly string[] = ['gpt-6-luna'];

export function decisionProviderOf(provider: AskBackendId): DecisionProviderId | null {
  return (DECISION_PROVIDER_IDS as readonly string[]).includes(provider) ? (provider as DecisionProviderId) : null;
}

export function providerHasDecisions(provider: AskBackendId): boolean {
  return decisionProviderOf(provider) !== null;
}

/** The decision model matching asks on this provider: the saved one, or the provider's default. */
export function decisionModelOf(
  provider: DecisionProviderId,
  saved: Partial<Record<DecisionProviderId, string | null>>,
): string {
  return saved[provider] ?? DEFAULT_DECISION_MODELS[provider];
}
