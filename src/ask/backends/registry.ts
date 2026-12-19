/** The Ask backends this build ships, keyed by id. A new kind adds one entry here. */
import type { LlmapiLimiter } from '../../llm/llmapiLimiter';
import type { AskHeldGate } from '../../llm/matchingGate';
import type { ToolStreamingProvider } from '../../llm/providers/types';
import { createLoopBackend } from './loop';
import { resolveAskBackendId, type AskBackend, type AskBackendId } from './types';

export interface AskBackendDeps {
  anthropic: () => ToolStreamingProvider;
  llmapi: () => ToolStreamingProvider;
  openrouter: () => ToolStreamingProvider;
  openai: () => ToolStreamingProvider;
  /** The user's own Ollama at the standard loopback address (simplify-ai-provider-settings D4). */
  ollama: () => ToolStreamingProvider;
  /** The shared llmapi.ai limiter (add-inbox-priorities D3): an LLM API answer holds priority matching while it runs. */
  llmapiLimiter?: LlmapiLimiter | undefined;
  /**
   * The matching gates of the other vendors (unify-ai-provider D6, simplify-ai-provider-settings D3): an answer holds
   * its vendor's gate, so matching on that vendor takes no new work while it runs.
   */
  matchingGates?: Partial<Record<'openrouter' | 'openai' | 'anthropic' | 'ollama', AskHeldGate>> | undefined;
}

/** The hook that holds a gate for one answer, or nothing when there is no gate. */
const holding = (gate: Pick<AskHeldGate, 'askStarted'> | undefined) =>
  gate ? { answerStarted: () => gate.askStarted() } : {};

export function createAskBackend(id: unknown, deps: AskBackendDeps): AskBackend {
  const resolved: AskBackendId = resolveAskBackendId(id);
  switch (resolved) {
    case 'anthropic':
      return createLoopBackend('anthropic', { provider: deps.anthropic(), ...holding(deps.matchingGates?.anthropic) });
    case 'llmapi':
      return createLoopBackend('llmapi', { provider: deps.llmapi(), ...holding(deps.llmapiLimiter) });
    // Each provider holds only its own matching gate: an OpenRouter answer never holds llmapi.ai's limiter.
    case 'openrouter':
      return createLoopBackend('openrouter', {
        provider: deps.openrouter(),
        ...holding(deps.matchingGates?.openrouter),
      });
    case 'openai':
      return createLoopBackend('openai', { provider: deps.openai(), ...holding(deps.matchingGates?.openai) });
    // The local model serves Ask first: matching on Ollama waits while an answer runs (D3).
    case 'ollama':
      return createLoopBackend('ollama', { provider: deps.ollama(), ...holding(deps.matchingGates?.ollama) });
  }
}
