/**
 * Priority matching's words that more than one screen says (unify-ai-provider D5, inbox-priorities spec "Matching stays
 * inside the provider's limits and reports its state"): the Priorities page's status line and Settings › AI provider.
 */
import type { AskBackendId } from '../../../../shared/web/askBackends';

/** The AI provider's short name in sentences. */
export const AI_PROVIDER_NAME: Record<AskBackendId, string> = {
  anthropic: 'Anthropic',
  llmapi: 'LLM API',
  openrouter: 'OpenRouter',
  openai: 'OpenAI',
  llamacpp: 'Bonsai',
};

/** Who answers the key: llmapi.ai serves LLM API; the others are their own service. */
const KEY_SERVICE: Record<AskBackendId, string> = { ...AI_PROVIDER_NAME, llmapi: 'llmapi.ai' };

/** Said while main reports `key-refused`: the provider answered its key with 401 or 403. */
export function priorityKeyRefusedText(provider: AskBackendId): string {
  return `${KEY_SERVICE[provider]} refused the ${AI_PROVIDER_NAME[provider]} key.`;
}

/** The Priorities page's line while the provider serves no decision models (`unavailable`). */
export function priorityUnavailableText(provider: AskBackendId): string {
  return `Matching is off: ${AI_PROVIDER_NAME[provider]} has no decision models.`;
}

/** Settings' note under the disabled switch while the provider serves no decision models. */
export function priorityUnavailableNote(provider: AskBackendId): string {
  return `${AI_PROVIDER_NAME[provider]} has no decision models, so matching is off. Choose LLM API, OpenRouter or OpenAI to turn it on.`;
}
