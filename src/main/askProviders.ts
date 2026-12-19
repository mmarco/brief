/**
 * The Ask providers for the vendor selected in Settings, each cloud one with its own key read on every request; Ollama
 * needs none and runs on this Mac only. Ask's backends and Group suggestions (refresh-people-and-suggest-groups D6)
 * share them: one provider set, no second protocol. Ask passes main's one llmapi.ai limiter (add-inbox-priorities D3),
 * so its LLM API requests and answers count against the account limit that priority matching shares, and the matching
 * gates of the other vendors, which its answers on those vendors hold (unify-ai-provider D6).
 */
import { nativeStep } from '../ask/backends/loop.js';
import type { AskBackendDeps } from '../ask/backends/registry.js';
import type { ModelStep } from '../ask/backends/types.js';
import type { LlmRoute, RouterEnv } from '../llm/askRoute.js';
import type { LlmapiLimiter } from '../llm/llmapiLimiter.js';
import { createAnthropicProvider } from '../llm/providers/anthropic.js';
import { createLlmapiProvider } from '../llm/providers/llmapi.js';
import { createOllamaProvider } from '../llm/providers/ollama.js';
import { cachedOllamaCatalog } from '../llm/ollamaModels.js';
import { createOpenAiProvider } from '../llm/providers/openai.js';
import { createOpenRouterProvider } from '../llm/providers/openrouter.js';

/** The state of the last catalog read: the Ollama provider refuses a too-old Ollama and names a stopped one (D10, D12). */
const ollamaState = () => cachedOllamaCatalog()?.state ?? null;

export function askProviders(
  routerEnv: () => RouterEnv,
  llmapiLimiter?: LlmapiLimiter,
  matchingGates?: AskBackendDeps['matchingGates'],
): AskBackendDeps {
  return {
    anthropic: () => createAnthropicProvider({ apiKey: routerEnv().ANTHROPIC_API_KEY ?? '', env: routerEnv() }),
    llmapi: () => createLlmapiProvider({ apiKey: routerEnv().LLMAPI_API_KEY ?? '', limiter: llmapiLimiter }),
    // OpenRouter is another provider with its own limit: its requests never count in the llmapi.ai limiter.
    openrouter: () => createOpenRouterProvider({ apiKey: routerEnv().OPENROUTER_API_KEY?.trim() ?? '' }),
    openai: () => createOpenAiProvider({ apiKey: routerEnv().OPENAI_API_KEY?.trim() ?? '' }),
    // The user's own Ollama at the standard loopback address, never Brief's embedding runtime (D4).
    ollama: () => createOllamaProvider({ state: ollamaState }),
    llmapiLimiter,
    // An answer holds matching on its own vendor only (unify-ai-provider D6, simplify-ai-provider-settings D3).
    matchingGates,
  };
}

/**
 * The model step of a background job on the Ask backend (Group suggestions, refresh-people-and-suggest-groups D6). Its
 * LLM API requests and a 429's Retry-After count in main's llmapi.ai limiter like Ask's (add-inbox-priorities D3), but
 * it opens no Ask answer, so it never holds priority matching.
 */
export function backgroundAskStep(
  routerEnv: () => RouterEnv,
  llmapiLimiter?: LlmapiLimiter,
): (route: LlmRoute) => ModelStep {
  const providers = askProviders(routerEnv, llmapiLimiter);
  return (route) => nativeStep(providers[route.backend](), route.reasoningEffort);
}
