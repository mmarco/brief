import { OPENROUTER_CEREBRAS_PROVIDER, openRouterCerebrasModel } from '../../shared/web/askBackends.js';
import { buildChatMessages, chatTools, streamChatCompletion } from './openaiChat.js';
import { withoutToolCalls } from './stream.js';
import { ProviderError, type ToolChatDelta, type ToolStreamingProvider } from './types.js';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export function createOpenRouterProvider({
  apiKey,
  fetchImpl = fetch,
}: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): ToolStreamingProvider {
  async function* run(
    selection: string,
    body: Record<string, unknown>,
    signal: AbortSignal,
  ): AsyncIterable<ToolChatDelta> {
    const model = openRouterCerebrasModel(selection);
    try {
      yield* streamChatCompletion({
        provider: 'openrouter',
        fetchImpl,
        url: `${OPENROUTER_BASE_URL}/chat/completions`,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        redirect: 'error',
        signal,
        now: Date.now,
        networkError: () => new ProviderError('openrouter', 'Could not reach OpenRouter.', { retryable: true }),
        errorLabel: 'OpenRouter',
        captureReplay: true,
        captureReasoning: true,
        body: {
          ...body,
          model: model ?? selection,
          ...(model !== null ? { provider: { only: [OPENROUTER_CEREBRAS_PROVIDER], allow_fallbacks: false } } : {}),
        },
      });
    } catch (error) {
      if (!(error instanceof ProviderError) || apiKey === '' || !error.message.includes(apiKey)) throw error;
      throw new ProviderError('openrouter', error.message.replaceAll(apiKey, '[key]'), {
        status: error.status,
        retryable: error.retryable,
        retryAfterMs: error.retryAfterMs,
      });
    }
  }

  return {
    id: 'openrouter',
    stream: (model, system, turns, signal) =>
      withoutToolCalls(run(model, { messages: buildChatMessages(system, turns) }, signal)),
    streamTools: (model, system, transcript, tools, signal, options) =>
      run(
        model,
        {
          messages: buildChatMessages(system, transcript),
          ...(tools.length > 0 && options?.toolChoice !== 'none' ? { tools: chatTools(tools) } : {}),
        },
        signal,
      ),
  };
}
