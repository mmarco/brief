/**
 * Priority matching's words that more than one screen says (unify-ai-provider D5, inbox-priorities spec "Matching stays
 * inside the provider's limits and reports its state"): the Priorities page's status line and Settings › AI provider.
 */
import type { AskBackendId } from '../../../../shared/web/askBackends';

/** The AI vendor's short name in sentences (simplify-ai-provider-settings: Ollama replaces Bonsai). */
export const AI_PROVIDER_NAME: Record<AskBackendId, string> = {
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  ollama: 'Ollama',
  llmapi: 'LLM API',
};

/** Who answers the key: llmapi.ai serves LLM API; the others are their own service. */
const KEY_SERVICE: Record<AskBackendId, string> = { ...AI_PROVIDER_NAME, llmapi: 'llmapi.ai' };

/** Said while main reports `key-refused`: the provider answered its key with 401 or 403. */
export function priorityKeyRefusedText(provider: AskBackendId): string {
  return `${KEY_SERVICE[provider]} refused the ${AI_PROVIDER_NAME[provider]} key.`;
}

/** Said while Ollama is the vendor and matching has no model to use because Ollama does not answer (design copy). */
export const PRIORITY_WAITS_FOR_OLLAMA = 'Matching waits until Ollama is running.';

/**
 * The Priorities page's line for `unavailable`. On Ollama, main reports it when no Matching model is saved and the
 * catalog lists none, which is the case while Ollama is not running: matching waits for it. On another vendor (the
 * legacy rule only), the vendor serves no decision models.
 */
export function priorityUnavailableText(provider: AskBackendId): string {
  if (provider === 'ollama') return PRIORITY_WAITS_FOR_OLLAMA;
  return `Matching is off: ${AI_PROVIDER_NAME[provider]} has no decision models.`;
}

/** Settings' note under the disabled switch while the provider serves no decision models. */
export function priorityUnavailableNote(provider: AskBackendId): string {
  return `${AI_PROVIDER_NAME[provider]} has no decision models, so matching is off. Choose LLM API, OpenRouter or OpenAI to turn it on.`;
}
