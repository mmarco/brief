/**
 * The user's own Ollama as an Ask vendor (openspec simplify-ai-provider-settings, D4): `POST /v1/chat/completions`
 * with `stream: true` at the standard loopback address. The wire format (messages, SSE chunks, tool-call accumulation)
 * lives in openaiChat.ts; this file keeps what is Ollama's own: the address rule and the error text.
 *
 * The request carries no Authorization header, no `reasoning_effort` and no sampling overrides: the model's own
 * defaults apply. No `max_tokens` (D46, D54).
 *
 * Loopback only: any other host is refused before a request, and a redirect fails the request, so this vendor can
 * never become a network route. Brief's own embedding Ollama (embeddingRuntime.ts) runs on a private port and is never
 * addressed here (D4).
 *
 * Every network failure, before or during the stream, reads as "Ollama is not running on this Mac" (D10). The answer
 * fails with Retry; nothing is sent to another vendor.
 */

import { userOllamaOrigin } from '../../main/localOllama.js';
import type { OllamaState } from '../../shared/web/ollama.js';
import {
  ProviderError,
  type ChatDelta,
  type ChatTurn,
  type ToolChatDelta,
  type ToolDefinition,
  type ToolStreamOptions,
  type ToolStreamingProvider,
  type ToolTranscriptItem,
} from './types.js';
import { withoutToolCalls } from './stream.js';
import { buildChatMessages, chatTools, streamChatCompletion } from './openaiChat.js';

// The copy lives beside the catalog type, so the Ask question box shows the same text before Send (D10).
import { OLLAMA_NO_MODEL_TEXT, OLLAMA_NOT_RUNNING, OLLAMA_TOO_OLD_TEXT } from '../../shared/web/ollama.js';
export { OLLAMA_NO_MODEL_TEXT, OLLAMA_NOT_RUNNING, OLLAMA_TOO_OLD_TEXT };

const removedModelText = (model: string): string =>
  `Ollama has no model named ${model}. Choose an installed model in Settings › AI provider.`;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

export interface OllamaProviderOptions {
  baseUrl?: string | undefined;
  fetch?: typeof fetch | undefined;
  now?: (() => number) | undefined;
  /**
   * The state of the last catalog read (src/llm/ollamaModels.ts), or null before the first read. Read before each
   * request: an Ollama too old for Brief gets nothing (D12), and with no model to ask a stopped Ollama says so (D10).
   */
  state?: (() => OllamaState | null) | undefined;
}

/** The base URL, or a refusal when it is not a loopback http(s) address. */
export function ollamaLoopbackBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError('ollama', `The Ollama address is not a URL: ${raw}`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new ProviderError('ollama', `Ollama must run on this Mac (127.0.0.1, localhost or ::1), not ${url.host}`);
  }
  return raw.replace(/\/+$/, '');
}

export function createOllamaProvider(opts: OllamaProviderOptions = {}): ToolStreamingProvider {
  const fetchImpl = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;

  async function* run(model: string, body: Record<string, unknown>, signal: AbortSignal): AsyncIterable<ToolChatDelta> {
    const baseUrl = ollamaLoopbackBaseUrl(opts.baseUrl ?? userOllamaOrigin());
    const state = opts.state?.() ?? null;
    if (state === 'too-old') throw new ProviderError('ollama', OLLAMA_TOO_OLD_TEXT);
    // No model saved and none in the last read: a stopped Ollama is "not running" with Retry, as a refused connection
    // is; only a running Ollama with no usable model names the empty list. A saved model is always asked, and the
    // connection says whether Ollama runs.
    if (model === '') {
      if (state !== 'running' && state !== 'no-model')
        throw new ProviderError('ollama', OLLAMA_NOT_RUNNING, { retryable: true });
      throw new ProviderError('ollama', OLLAMA_NO_MODEL_TEXT);
    }
    const stream = streamChatCompletion({
      provider: 'ollama',
      fetchImpl,
      url: `${baseUrl}/v1/chat/completions`,
      signal,
      now,
      redirect: 'error',
      networkError: (err: unknown): ProviderError =>
        new ProviderError('ollama', OLLAMA_NOT_RUNNING, { retryable: true, cause: err }),
      errorLabel: 'Ollama',
      headers: { 'content-type': 'application/json' },
      body: { model, ...body },
    });
    try {
      yield* stream;
    } catch (err) {
      // A saved model that is no longer installed: Ollama answers 404 (the "Saved model removed" scenario).
      if (err instanceof ProviderError && err.status === 404)
        throw new ProviderError('ollama', removedModelText(model), { status: 404, cause: err });
      throw err;
    }
  }

  return {
    id: 'ollama',
    async *stream(
      modelId: string,
      system: string,
      turns: readonly ChatTurn[],
      signal: AbortSignal,
    ): AsyncIterable<ChatDelta> {
      const messages = [
        { role: 'system', content: system },
        ...turns.map((t) => ({ role: t.role, content: t.content })),
      ];
      yield* withoutToolCalls(run(modelId, { messages }, signal));
    },
    streamTools(
      modelId: string,
      system: string,
      transcript: readonly ToolTranscriptItem[],
      tools: readonly ToolDefinition[],
      signal: AbortSignal,
      options: ToolStreamOptions = {},
    ): AsyncIterable<ToolChatDelta> {
      const withTools = tools.length > 0 && options.toolChoice !== 'none';
      return run(
        modelId,
        {
          messages: buildChatMessages(system, transcript),
          ...(withTools ? { tools: chatTools(tools) } : {}),
        },
        signal,
      );
    },
  };
}
