/**
 * The matching stages the saved vendor runs (simplify-ai-provider-settings D1, D2, D3). The vendor is the saved Ask
 * backend; main derives the existing reranker and classifier routes from it, so the matcher keeps its owners.
 *
 * - OpenRouter runs two stages: its Shortlist model, then its Matching model in the kind stored with it.
 * - Every other vendor runs one stage with no shortlist: Claude and Ollama in structured chat, OpenAI and LLM API in
 *   the decision format.
 */
import {
  DEFAULT_MATCHING_MODELS,
  DEFAULT_SHORTLIST_MODEL,
  type LlmSettings,
  type PriorityClassifierRoute,
  type PriorityRerankerRoute,
} from './types/settings.js';

export interface MatchingRoutes {
  /** null = no shortlist stage: matching keeps corpus order (D2). */
  shortlist: PriorityRerankerRoute | null;
  /** null only on Ollama with no saved Matching model and no installed model to default to. */
  classifier: PriorityClassifierRoute | null;
}

/**
 * The routes for the saved vendor. `ollamaDefault` is the most recently modified installed Ollama model that can
 * return structured answers, or null when there is none (D4); only Ollama reads it.
 */
export function matchingRoutes(settings: LlmSettings, ollamaDefault: string | null): MatchingRoutes {
  const saved = settings.matchingModels;
  switch (settings.ask.backend) {
    case 'openrouter': {
      const model = saved.openrouter ?? DEFAULT_MATCHING_MODELS.openrouter;
      return {
        shortlist: { provider: 'openrouter', model: settings.shortlistModel ?? DEFAULT_SHORTLIST_MODEL },
        classifier: { provider: 'openrouter', kind: model.kind, model: model.id },
      };
    }
    case 'anthropic':
      return {
        shortlist: null,
        classifier: {
          provider: 'anthropic',
          kind: 'chat',
          model: saved.anthropic ?? DEFAULT_MATCHING_MODELS.anthropic,
        },
      };
    case 'openai':
      return {
        shortlist: null,
        classifier: { provider: 'openai', kind: 'decision', model: saved.openai ?? DEFAULT_MATCHING_MODELS.openai },
      };
    case 'llmapi':
      return {
        shortlist: null,
        classifier: { provider: 'llmapi', kind: 'decision', model: saved.llmapi ?? DEFAULT_MATCHING_MODELS.llmapi },
      };
    case 'ollama': {
      const model = saved.ollama ?? ollamaDefault;
      return { shortlist: null, classifier: model === null ? null : { provider: 'ollama', kind: 'chat', model } };
    }
  }
}
