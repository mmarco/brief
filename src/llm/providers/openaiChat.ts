/**
 * The OpenAI chat-completions wire format, owned once (openspec
 * add-llmapi-ask-backend, design D2). The user's Ollama (ollama.ts), the
 * llmapi.ai gateway (llmapi.ts), OpenRouter and OpenAI speak it; each adapter passes only what
 * differs: its URL rule, headers, extra body fields and error text.
 *
 *   SSE ──▶ readLines('\n' ONLY) ──▶ `data: {chunk}` ──▶ ToolChatDelta
 *                                    delta.content           → text
 *                                    delta.reasoning_content → dropped (B4)
 *                                    delta.tool_calls[index] → accumulated,
 *                                                              emitted at the end
 *                                    usage                   → usage
 *
 * Lines are split on '\n' and nothing else: model text can hold U+2028 or
 * U+2029, and `node:readline` would break the frame there (CLAUDE.md).
 *
 * Replay (design D3): a thinking model behind an OpenAI-compatible surface
 * may attach opaque reasoning context to a tool call (Gemini 3:
 * `extra_content.google.thought_signature`) and refuse the next round when
 * the replayed call lacks it. With `captureReplay`, every field of a streamed
 * call other than id, type, index and function is kept on `ToolCall.replay`,
 * and buildChatMessages spreads it back onto that call. The runner keeps the
 * provider's own ToolCall objects for the rest of the answer, so the data
 * survives every round; it is never persisted.
 */

import {
  ProviderError,
  readLines,
  type ToolCall,
  type ToolChatDelta,
  type ToolDefinition,
  type ToolTranscriptItem,
} from './types.js';
import { openStream, settleStreamError, type OpenStream } from './stream.js';

interface ChunkToolCall {
  index?: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
  [extra: string]: unknown;
}
interface CompletionChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      tool_calls?: ChunkToolCall[];
      reasoning_details?: unknown[] | null;
      reasoning?: string | null;
      reasoning_content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number } | null;
  };
  error?: { message?: string };
}

/** The fields of a streamed call the wire format itself defines; anything else is replay data. */
const CALL_FIELDS = new Set(['index', 'id', 'type', 'function']);

export interface ChatCompletionStream extends Omit<OpenStream, 'body'> {
  body: Record<string, unknown>;
  /** The name a mid-stream `error` chunk is attributed to ("Ollama: …"). */
  errorLabel: string;
  /** Keep a call's extra fields on `ToolCall.replay`. */
  captureReplay?: boolean | undefined;
  /** Keep OpenRouter reasoning on the assistant message during tool continuation. */
  captureReasoning?: boolean | undefined;
}

/** The neutral transcript as OpenAI chat messages: one system message, first. */
export function buildChatMessages(
  system: string,
  transcript: readonly ToolTranscriptItem[],
): Record<string, unknown>[] {
  return [
    { role: 'system', content: system },
    ...transcript.map((item) => {
      if (item.role === 'tool') return { role: 'tool', tool_call_id: item.toolCallId, content: item.content };
      if (item.role === 'assistant' && item.toolCalls?.length) {
        return {
          role: 'assistant',
          content: item.content,
          ...item.reasoningReplay,
          tool_calls: item.toolCalls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) || '{}' },
            ...(c.replay ?? {}),
          })),
        };
      }
      return { role: item.role, content: item.content };
    }),
  ];
}

/** Brief's tools as OpenAI function tools. */
export function chatTools(tools: readonly ToolDefinition[]): Record<string, unknown>[] {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

/**
 * One streaming chat-completions request, as deltas. A Stop, before or
 * during the stream, ends it as `cancelled`; every other failure is a
 * ProviderError from openStream, the error chunk, or `networkError`.
 */
export async function* streamChatCompletion(o: ChatCompletionStream): AsyncIterable<ToolChatDelta> {
  const { errorLabel, captureReplay, captureReasoning, body, ...request } = o;
  const stream = await openStream({
    ...request,
    body: { stream: true, stream_options: { include_usage: true }, ...body },
  });
  if (stream === 'cancelled') {
    yield { type: 'done', finish: 'cancelled' };
    return;
  }

  const calls = new Map<number, { id: string; name: string; args: string; replay: Record<string, unknown> }>();
  const reasoningDetails: unknown[] = [];
  let reasoning = '';
  let finish: 'stop' | 'length' = 'stop';
  try {
    for await (const line of readLines(stream)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') break;
      const chunk = parseChunk(data);
      if (chunk === null) continue;
      if (chunk.error) throw new ProviderError(o.provider, `${errorLabel}: ${chunk.error.message ?? 'error'}`);

      const choice = chunk.choices?.[0];
      if (choice?.finish_reason === 'error') throw new ProviderError(o.provider, `${errorLabel}: stream failed`);
      const text = choice?.delta?.content;
      if (typeof text === 'string' && text !== '') yield { type: 'text', text };
      if (captureReasoning) {
        for (const detail of choice?.delta?.reasoning_details ?? []) reasoningDetails.push(detail);
        const segment = choice?.delta?.reasoning ?? choice?.delta?.reasoning_content;
        if (typeof segment === 'string') reasoning += segment;
      }
      for (const part of choice?.delta?.tool_calls ?? []) {
        const index = part.index ?? 0;
        const slot = calls.get(index) ?? { id: '', name: '', args: '', replay: {} };
        if (typeof part.id === 'string' && part.id !== '') slot.id = part.id;
        if (typeof part.function?.name === 'string') slot.name += part.function.name;
        if (typeof part.function?.arguments === 'string') slot.args += part.function.arguments;
        if (captureReplay) {
          for (const [key, value] of Object.entries(part))
            if (!CALL_FIELDS.has(key)) slot.replay[key] = mergeReplay(slot.replay[key], value);
        }
        calls.set(index, slot);
      }
      if (choice?.finish_reason === 'length') finish = 'length';
      if (chunk.usage) {
        // OpenAI reports cache reads as prompt_tokens_details.cached_tokens and
        // no cache writes; a server that omits the detail reads as 0.
        yield {
          type: 'usage',
          inputTokens: chunk.usage.prompt_tokens ?? 0,
          outputTokens: chunk.usage.completion_tokens ?? 0,
          cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: 0,
        };
      }
    }
  } catch (err) {
    yield { type: 'done', finish: settleStreamError(err, o.signal, o.networkError) };
    return;
  }

  let made = 0;
  for (const [, slot] of [...calls].sort(([a], [b]) => a - b)) {
    if (slot.name === '') continue;
    made++;
    const call: ToolCall = {
      id: slot.id || `call_${made}`,
      name: slot.name,
      arguments: parseArguments(slot.args),
      ...(Object.keys(slot.replay).length > 0 ? { replay: slot.replay } : {}),
    };
    yield { type: 'tool_call', call };
  }
  if (made > 0 && reasoningDetails.length > 0)
    yield { type: 'reasoning_replay', replay: { reasoning_details: reasoningDetails } };
  else if (made > 0 && reasoning !== '') yield { type: 'reasoning_replay', replay: { reasoning } };
  yield { type: 'done', finish };
}

/** A call's arguments as an object; anything unparseable reads as none. */
export function parseArguments(raw: string): Record<string, unknown> {
  if (raw.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** Objects merge key by key across chunks; any other later value replaces the earlier one. */
function mergeReplay(prev: unknown, next: unknown): unknown {
  if (isPlainObject(prev) && isPlainObject(next)) {
    const out: Record<string, unknown> = { ...prev };
    for (const [key, value] of Object.entries(next)) out[key] = mergeReplay(out[key], value);
    return out;
  }
  return next === undefined || next === null ? prev : next;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseChunk(data: string): CompletionChunk | null {
  try {
    const parsed: unknown = JSON.parse(data);
    // Justified cast: an OpenAI-style SSE chunk, narrowed field by field at
    // every read site above rather than trusted wholesale.
    return typeof parsed === 'object' && parsed !== null ? (parsed as CompletionChunk) : null;
  } catch {
    return null;
  }
}
