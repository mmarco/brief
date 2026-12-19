/**
 * The `loop` Ask backends: Brief runs the tool loop over a provider.
 * OpenRouter, Anthropic, OpenAI, the user's Ollama and the llmapi.ai gateway
 * all call tools natively.
 */
import type { ToolStreamingProvider } from '../../llm/providers/types';
import { runToolLoop, type RunnerOptions } from '../runner';
import type { AskBackend, AskBackendId, ModelStep } from './types';

export const nativeStep =
  (provider: ToolStreamingProvider, reasoningEffort?: string | null): ModelStep =>
  (modelId, system, transcript, tools, toolChoice, signal) =>
    provider.streamTools(modelId, system, transcript, tools, signal, {
      toolChoice,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    });

export interface LoopBackendDeps {
  provider: ToolStreamingProvider;
  runner?: RunnerOptions;
  /**
   * Called when one answer starts; the returned function is called once when it ends, also when it fails or is
   * stopped. The LLM API backend holds priority matching with it (add-inbox-priorities D3).
   */
  answerStarted?: (() => () => void) | undefined;
}

export function createLoopBackend(id: AskBackendId, deps: LoopBackendDeps): AskBackend {
  return {
    kind: 'loop',
    id,
    async *run(turn, host, signal) {
      const answerEnded = deps.answerStarted?.();
      try {
        yield* runToolLoop(nativeStep(deps.provider, turn.reasoningEffort), turn, host, signal, deps.runner);
      } finally {
        answerEnded?.();
      }
    },
  };
}
