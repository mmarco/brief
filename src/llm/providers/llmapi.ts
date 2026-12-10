/**
 * LLM API (llmapi.ai), a gateway to models from OpenAI, Google, Anthropic
 * and others behind one key (openspec add-llmapi-ask-backend). It speaks
 * OpenAI chat completions, so the wire format is openaiChat.ts's; this file
 * adds only the gateway's origin, its auth and its error text.
 *
 *   POST https://api.llmapi.ai/v1/chat/completions   Authorization: Bearer <key>
 *
 * The origin is fixed (design Non-Goals): a configurable URL would let the
 * key go to another host, and a redirect fails the request for the same
 * reason (D9). The key never appears in an error: a gateway body that echoes
 * it is redacted before it becomes a ProviderError message.
 *
 * The model's reasoning replay data, when a gateway returns any, is kept on
 * the tool call for the rest of the answer (captureReplay, design D3). The
 * 2026-09-25 probe saw none: the gateway keeps Gemini's signatures itself.
 */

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
import type { LlmapiLimiter } from '../llmapiLimiter.js';
import { DEFAULT_DECISION_MODELS } from '../../shared/web/decisionProviders.js';
import { assertQuestionCount, postDecision, readInputTokens, readNoulAnswers } from '../decisions/http.js';
import {
  CONVERSATION_GATE_CRITERIA,
  conversationGateInstructions,
  DECISION_CRITERIA,
  decisionInstructions,
  type DecisionClient,
} from '../decisions/types.js';

export const LLMAPI_ORIGIN = 'https://api.llmapi.ai';

export interface LlmapiProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => number) | undefined;
  /**
   * The shared llmapi.ai limiter (add-inbox-priorities D3), given only on the Ask path: each request is recorded just
   * before it is sent, and a 429 with Retry-After holds priority matching for that time. Ask itself never waits on it.
   */
  limiter?: Pick<LlmapiLimiter, 'recordAsk' | 'providerWait'> | undefined;
}

export function createLlmapiProvider(opts: LlmapiProviderOptions): ToolStreamingProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? Date.now;
  const redact = (text: string): string => (opts.apiKey === '' ? text : text.split(opts.apiKey).join('[key]'));

  async function* run(body: Record<string, unknown>, signal: AbortSignal): AsyncIterable<ToolChatDelta> {
    try {
      // gstack-shortcut(dec-llmapi-no-max-tokens): no max_tokens (D46/D54,
      // design D8). Its reasoning_effort half was reversed by
      // benchmark-fast-ask-models D3: an effort is sent when one is chosen,
      // from the levels the gateway lists. The gateway names no per-model
      // output ceiling, so Brief cannot ask for "the model's maximum" the way
      // anthropic.ts does, and a fixed number would be the stale table D68
      // removed. Cost: a model whose upstream requires the field gets the
      // gateway's default; the 2026-09-25 probe measured claude-sonnet-5 at
      // 13,844 output tokens ending with `stop`, so none is low today.
      // streamChatCompletion sends its one request first, so this records it just before it goes out.
      opts.limiter?.recordAsk();
      yield* streamChatCompletion({
        provider: 'llmapi',
        fetchImpl,
        url: `${LLMAPI_ORIGIN}/v1/chat/completions`,
        signal,
        now,
        redirect: 'error',
        networkError: (err: unknown) =>
          new ProviderError(
            'llmapi',
            `Could not reach llmapi.ai: ${err instanceof Error ? err.message : String(err)}`,
            { retryable: true, cause: err },
          ),
        errorLabel: 'llmapi.ai',
        captureReplay: true,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.apiKey}` },
        body,
      });
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      if (err.status === 429 && err.retryAfterMs !== null) opts.limiter?.providerWait(err.retryAfterMs);
      const message = redact(err.message);
      if (message === err.message) throw err;
      throw new ProviderError('llmapi', message, {
        status: err.status,
        retryable: err.retryable,
        retryAfterMs: err.retryAfterMs,
      });
    }
  }

  return {
    id: 'llmapi',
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
      yield* withoutToolCalls(run({ model: modelId, messages }, signal));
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
        {
          model: modelId,
          messages: buildChatMessages(system, transcript),
          ...(withTools ? { tools: chatTools(tools) } : {}),
          // Only when chosen (benchmark-fast-ask-models D3): some models refuse
          // tools without it (gpt-6-luna needs `none`); no choice keeps the
          // gateway's default, as before.
          ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
        },
        signal,
      );
    },
  };
}

/**
 * Priority matching on LLM API (openspec add-inbox-priorities D1, D2; unify-ai-provider D4): the decision client of the
 * LLM API provider, with the decision model the user chose or the default.
 *
 *   POST https://api.llmapi.ai/v1/systemone   Authorization: Bearer <key>
 *
 * One request holds one message as `state` and one yes/no (`noul`) question per priority, keyed by the caller's
 * question id. The gateway refuses a `noul` question without the `criteria` object. The HTTP rules are in
 * src/llm/decisions/http.ts.
 */
export const LLMAPI_DECISION_MODEL = DEFAULT_DECISION_MODELS.llmapi;

export const llmapiDecide: DecisionClient = async (opts, request, signal) => {
  const ids = assertQuestionCount('llmapiDecide', request);
  const questions = Object.fromEntries(
    Object.entries(request.questions).map(([id, text]) => [
      id,
      {
        type: 'noul',
        instructions:
          request.instructionMode === 'conversation-gate'
            ? conversationGateInstructions(text)
            : decisionInstructions(text, request.grounded),
        criteria: request.instructionMode === 'conversation-gate' ? CONVERSATION_GATE_CRITERIA : DECISION_CRITERIA,
      },
    ]),
  );
  const posted = await postDecision(
    {
      url: `${LLMAPI_ORIGIN}/v1/systemone`,
      apiKey: opts.apiKey,
      fetchImpl: opts.fetchImpl,
      body: { model: opts.model, state: request.state, questions },
    },
    signal,
  );
  if (!posted.ok) return posted;
  const answers = readNoulAnswers(posted.body, ids);
  if (Object.keys(answers).length === 0) return { ok: false, reason: 'unreadable' };
  return { ok: true, answers, inputTokens: readInputTokens(posted.body) };
};
