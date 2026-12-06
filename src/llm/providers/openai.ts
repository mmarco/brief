/**
 * OpenAI (unify-ai-provider D8): Ask on the OpenAI API with the user's own key. It speaks OpenAI chat completions, so
 * the wire format is openaiChat.ts's; this file adds only the fixed origin, the auth and the error text.
 *
 *   POST https://api.openai.com/v1/chat/completions   Authorization: Bearer <key>
 *
 * The origin is fixed and a redirect fails the request, so the key goes to no other host. The key never appears in an
 * error: a body that echoes it is redacted before it becomes a ProviderError message. The default model runs with
 * reasoning effort `none`, the pair benchmarked through the LLM API gateway; any other model gets no effort.
 */
import { DEFAULT_OPENAI_MODEL } from '../../shared/web/types.js';
import { buildChatMessages, chatTools, streamChatCompletion } from './openaiChat.js';
import { withoutToolCalls } from './stream.js';
import { ProviderError, type ToolChatDelta, type ToolStreamingProvider } from './types.js';

export const OPENAI_ORIGIN = 'https://api.openai.com';

export function createOpenAiProvider({
  apiKey,
  fetchImpl = fetch,
}: {
  apiKey: string;
  fetchImpl?: typeof fetch;
}): ToolStreamingProvider {
  const redact = (text: string): string => (apiKey === '' ? text : text.split(apiKey).join('[key]'));

  async function* run(model: string, body: Record<string, unknown>, signal: AbortSignal): AsyncIterable<ToolChatDelta> {
    try {
      yield* streamChatCompletion({
        provider: 'openai',
        fetchImpl,
        url: `${OPENAI_ORIGIN}/v1/chat/completions`,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        redirect: 'error',
        signal,
        now: Date.now,
        networkError: () => new ProviderError('openai', 'Could not reach OpenAI.', { retryable: true }),
        errorLabel: 'OpenAI',
        captureReplay: true,
        body: {
          ...body,
          model,
          ...(model === DEFAULT_OPENAI_MODEL ? { reasoning_effort: 'none' } : {}),
        },
      });
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      const message = redact(error.message);
      if (message === error.message) throw error;
      throw new ProviderError('openai', message, {
        status: error.status,
        retryable: error.retryable,
        retryAfterMs: error.retryAfterMs,
      });
    }
  }

  return {
    id: 'openai',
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
