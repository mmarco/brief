/**
 * Ask routing: which backend and model answer. Only the backend the user
 * selected ever answers (REV-24, complete-uat-ws06-ask-sessions).
 *
 *   resolveAskRoute(backend, modelId, env, llmapiEffort, ollamaDefault)
 *     ├─ 'ollama'                        → Tier 0, the saved model, else the newest installed model that can use tools
 *     │    (main's cached catalog, src/llm/ollamaModels.ts), else OLLAMA_NO_MODEL: the provider then fails naming Settings
 *     ├─ a cloud backend without ITS key → not ready: main refuses the question before any row or request
 *     │    ('anthropic' needs ANTHROPIC_API_KEY, 'llmapi' needs LLMAPI_API_KEY: the key saved in Settings, else the
 *     │    environment's, as main's key store resolves them per request; src/main/askKeys.ts)
 *     ├─ 'anthropic'                     → Tier 1, the saved model or the Claude default
 *     ├─ 'openrouter' / 'openai'         → Tier 1, the saved model or that provider's default
 *     └─ 'llmapi'                        → Tier 1, the saved model or the LLM API default
 *
 * Ask sends every context to the backend the user chose (mcp-tool-ask, user
 * decision 2026-09-22): there is no personal gate, no `ambiguous` lock (D42)
 * and no env tier ceiling (D67). One cloud backend's key never stands in for
 * the other's, and a missing key routes nowhere: not to the other cloud
 * backend (add-llmapi-ask-backend) and no longer to this Mac either. Answers an
 * earlier version ran locally for a missing key keep their stored 'no-key'
 * reason and label; this resolver never produces one.
 */
import {
  DEFAULT_ANTHROPIC_MODEL,
  DEFAULT_LLMAPI_EFFORT,
  DEFAULT_LLMAPI_MODEL,
  DEFAULT_OPENAI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  type LlmDowngradeReason,
} from '../shared/web/types.js';
import {
  isLlmapiEffort,
  type AskBackendId,
  type KeyedAskBackendId,
  type LlmapiEffort,
} from '../shared/web/askBackends.js';

export type LlmTier = 0 | 1;

export interface LlmRoute {
  /** The backend that answers: always the selected one. */
  backend: AskBackendId;
  tier: LlmTier;
  modelId: string;
  /** Stored rows only: answers an earlier version downgraded keep their reason. The resolver always gives null. */
  downgradeReason: LlmDowngradeReason | null;
  /** LLM API only: the `reasoning_effort` to send, or null to send none (benchmark-fast-ask-models D3). */
  reasoningEffort: LlmapiEffort | null;
}

/** A cloud backend, the only kind that needs a key. */
export type KeyedAskBackend = KeyedAskBackendId;
export type AskKeyName = 'ANTHROPIC_API_KEY' | 'LLMAPI_API_KEY' | 'OPENROUTER_API_KEY' | 'OPENAI_API_KEY';

/** The selected backend's route, or why it cannot answer. */
export type AskRouteResult =
  { ready: true; route: LlmRoute } | { ready: false; backend: KeyedAskBackend; missingKey: AskKeyName };

export interface RouterEnv {
  ANTHROPIC_API_KEY?: string | undefined;
  /** The llmapi.ai gateway's key (add-llmapi-ask-backend). */
  LLMAPI_API_KEY?: string | undefined;
  OPENROUTER_API_KEY?: string | undefined;
  /** The OpenAI API's key (unify-ai-provider). */
  OPENAI_API_KEY?: string | undefined;
  /**
   * Overrides the newest installed Ollama model when none is saved. It must name an installed Ollama tag: a leftover
   * Bonsai name from before simplify-ai-provider-settings D5 makes Ollama answer 404.
   */
  BRIEF_LLM_MODEL_T0?: string | undefined;
  /** Overrides the Claude default model. */
  BRIEF_LLM_MODEL_T1?: string | undefined;
  /** Overrides the LLM API default model. */
  BRIEF_LLM_MODEL_LLMAPI?: string | undefined;
  /** Overrides the LLM API default effort (benchmark-fast-ask-models D3). */
  BRIEF_LLM_EFFORT_LLMAPI?: string | undefined;
  /** Dev override for the per-model max output (providers/types.ts). */
  BRIEF_LLM_MAX_OUTPUT?: string | undefined;
}

/**
 * The Ollama route's model when none is saved and no installed model can use tools. The Ollama provider refuses it
 * before any request, with a message that names Settings (src/llm/providers/ollama.ts).
 */
export const OLLAMA_NO_MODEL = '';
/** The Claude default (D54); `BRIEF_LLM_MODEL_T1` still wins. */
export const DEFAULT_T1_MODEL = DEFAULT_ANTHROPIC_MODEL;

const hasKey = (value: string | undefined): boolean => value !== undefined && value !== '';

export const ASK_KEY_ENV_NAMES: Record<KeyedAskBackend, AskKeyName> = {
  anthropic: 'ANTHROPIC_API_KEY',
  llmapi: 'LLMAPI_API_KEY',
  openrouter: 'OPENROUTER_API_KEY',
  openai: 'OPENAI_API_KEY',
};

/** Whether a cloud backend's own key is configured: the one rule routing and the readiness read share. */
export function askBackendKeyPresent(backend: KeyedAskBackend, env: RouterEnv): boolean {
  if (backend === 'openrouter') return hasKey(env.OPENROUTER_API_KEY?.trim());
  if (backend === 'openai') return hasKey(env.OPENAI_API_KEY?.trim());
  return hasKey(env[ASK_KEY_ENV_NAMES[backend]]);
}

export function resolveAskRoute(
  backend: AskBackendId,
  modelId: string | null,
  env: RouterEnv,
  llmapiEffort: LlmapiEffort | null = null,
  ollamaDefault: string | null = null,
): AskRouteResult {
  if (backend === 'ollama') {
    // Ollama needs no key (D4): the saved model, else the newest installed one the caller read from its cached catalog.
    const modelOf = modelId ?? env.BRIEF_LLM_MODEL_T0 ?? ollamaDefault ?? OLLAMA_NO_MODEL;
    return { ready: true, route: { backend, tier: 0, modelId: modelOf, downgradeReason: null, reasoningEffort: null } };
  }
  if (!askBackendKeyPresent(backend, env)) return { ready: false, backend, missingKey: ASK_KEY_ENV_NAMES[backend] };
  if (backend === 'openrouter') {
    return {
      ready: true,
      route: {
        backend,
        tier: 1,
        modelId: modelId ?? DEFAULT_OPENROUTER_MODEL,
        downgradeReason: null,
        reasoningEffort: null,
      },
    };
  }
  if (backend === 'openai') {
    // The provider sends the default model's effort itself (src/llm/providers/openai.ts, unify-ai-provider D8).
    return {
      ready: true,
      route: {
        backend,
        tier: 1,
        modelId: modelId ?? DEFAULT_OPENAI_MODEL,
        downgradeReason: null,
        reasoningEffort: null,
      },
    };
  }
  if (backend === 'anthropic') {
    const route: LlmRoute = {
      backend,
      tier: 1,
      modelId: modelId ?? env.BRIEF_LLM_MODEL_T1 ?? DEFAULT_T1_MODEL,
      downgradeReason: null,
      reasoningEffort: null,
    };
    return { ready: true, route };
  }
  // LLM API (benchmark-fast-ask-models D3): the saved effort always wins. With no
  // saved model, the env effort. Otherwise the shipped default model, however it
  // was chosen (by default or by name), runs at the effort it was benchmarked
  // with: GPT-6 models call no tools without one.
  const envEffort = isLlmapiEffort(env.BRIEF_LLM_EFFORT_LLMAPI) ? env.BRIEF_LLM_EFFORT_LLMAPI : null;
  const resolvedModel = modelId ?? env.BRIEF_LLM_MODEL_LLMAPI ?? DEFAULT_LLMAPI_MODEL;
  const reasoningEffort =
    llmapiEffort ??
    (modelId === null ? envEffort : null) ??
    (resolvedModel === DEFAULT_LLMAPI_MODEL ? DEFAULT_LLMAPI_EFFORT : null);
  return { ready: true, route: { backend, tier: 1, modelId: resolvedModel, downgradeReason: null, reasoningEffort } };
}
