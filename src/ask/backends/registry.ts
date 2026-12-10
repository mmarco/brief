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
  llamacpp: () => ToolStreamingProvider;
  /** The shared llmapi.ai limiter (add-inbox-priorities D3): an LLM API answer holds priority matching while it runs. */
  llmapiLimiter?: LlmapiLimiter | undefined;
  /** The matching gates of the other decision providers (unify-ai-provider D6): an answer holds its provider's gate. */
  matchingGates?: Partial<Record<'openrouter' | 'openai' | 'anthropic', AskHeldGate>> | undefined;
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
    case 'llamacpp':
      return createLoopBackend('llamacpp', { provider: deps.llamacpp() });
  }
}
