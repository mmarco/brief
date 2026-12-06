/**
 * Anthropic streaming provider — `POST /v1/messages` with `stream: true`,
 * plain `fetch` (CLAUDE.md: no SDK dependency in the main bundle).
 *
 *   chunks ──▶ readLines('\n' only) ──▶ SSE events ──▶ ChatDelta
 *
 * SSE frames are parsed ACROSS chunk boundaries: a frame is `data:` lines up
 * to the next blank line, and a chunk may end anywhere — mid-line, mid-frame,
 * or mid-UTF-8-character.
 *
 *   message_start        → usage (input, cache read, cache write)
 *   content_block_delta  → text          (delta.type === 'text_delta')
 *   message_delta        → usage (output) + stop_reason
 *                          'max_tokens' → finish 'length' (D54)
 *   message_stop         → done
 *   error                → ProviderError (overloaded/api → retryable)
 *
 * Tools (streamTools, mcp-tool-ask): a `tool_use` content block opens at
 * content_block_start (id, name), its input arrives as `input_json_delta`
 * fragments, and content_block_stop closes it into one `tool_call`. Results
 * go back as `tool_result` blocks in the next user message.
 *
 * Prompt caching (D62): the turn flagged `cacheBreakpoint` carries
 * `cache_control` on its LAST content block. Every turn is sent as a
 * one-block array so "last block" is unambiguous.
 *
 * max_tokens is the model's maximum output, never a Brief-chosen cap
 * (D54/D68). It is READ from `GET /v1/models/{id}` on first use of a model
 * and cached for the process; see `resolveMaxOutputTokens` in ./types.ts for
 * why it is not a hardcoded table.
 */

import {
  ProviderError,
  isAbortError,
  resolveMaxOutputTokens,
  readLines,
  type ChatDelta,
  type ChatTurn,
  type MaxOutputEnv,
  type ToolCall,
  type ToolChatDelta,
  type ToolDefinition,
  type ToolStreamOptions,
  type ToolStreamingProvider,
  type ToolTranscriptItem,
} from './types.js';
import { openStream, settleStreamError, withoutToolCalls } from './stream.js';

const DEFAULT_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';

export interface AnthropicProviderOptions {
  apiKey: string;
  fetchImpl?: typeof fetch | undefined;
  baseUrl?: string | undefined;
  /** Only read for BRIEF_LLM_MAX_OUTPUT. */
  env?: MaxOutputEnv | undefined;
  now?: (() => number) | undefined;
}

interface AnthropicTextBlock {
  type: 'text';
  text: string;
  cache_control?: { type: 'ephemeral' };
}

interface AnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

// The event shapes Brief reads. Anthropic sends more fields and more event
// types (ping, content_block_start/stop, thinking deltas); anything not
// listed here is ignored on purpose, so a new event type cannot break a
// stream that is already running.
interface AnthropicStreamEvent {
  type?: string;
  index?: number;
  message?: { usage?: AnthropicUsage };
  content_block?: { type?: string; id?: string; name?: string };
  delta?: { type?: string; text?: string; partial_json?: string; stop_reason?: string | null };
  usage?: AnthropicUsage;
  error?: { type?: string; message?: string };
}

type AnthropicBlock =
  | AnthropicTextBlock
  | {
      type: 'tool_use';
      id: string;
      name: string;
      input: Record<string, unknown>;
      cache_control?: { type: 'ephemeral' };
    }
  | {
      type: 'tool_result';
      tool_use_id: string;
      content: string;
      is_error?: boolean;
      cache_control?: { type: 'ephemeral' };
    };

/**
 * The neutral transcript as Anthropic messages: consecutive tool results
 * become one user message of `tool_result` blocks, an assistant turn carries
 * its text then its `tool_use` blocks. A flagged item carries cache_control
 * on its last block (D62).
 */
export function buildAnthropicToolMessages(
  transcript: readonly ToolTranscriptItem[],
): Array<{ role: 'user' | 'assistant'; content: AnthropicBlock[] }> {
  const out: Array<{ role: 'user' | 'assistant'; content: AnthropicBlock[] }> = [];
  const cache = { type: 'ephemeral' } as const;
  for (const item of transcript) {
    if (item.role === 'tool') {
      const block: AnthropicBlock = {
        type: 'tool_result',
        tool_use_id: item.toolCallId,
        content: item.content,
        ...(item.isError ? { is_error: true } : {}),
      };
      if (item.cacheBreakpoint === true) block.cache_control = cache;
      const last = out.at(-1);
      if (last?.role === 'user' && last.content.every((b) => b.type === 'tool_result')) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
      continue;
    }
    if (item.role === 'user') {
      const block: AnthropicTextBlock = { type: 'text', text: item.content };
      if (item.cacheBreakpoint === true) block.cache_control = cache;
      out.push({ role: 'user', content: [block] });
      continue;
    }
    const blocks: AnthropicBlock[] = [];
    if (item.content !== '') blocks.push({ type: 'text', text: item.content });
    for (const call of item.toolCalls ?? [])
      blocks.push({ type: 'tool_use', id: call.id, name: call.name, input: call.arguments });
    // Anthropic refuses an empty assistant turn.
    if (blocks.length === 0) blocks.push({ type: 'text', text: '(no answer)' });
    out.push({ role: 'assistant', content: blocks });
  }
  return out;
}

export function buildAnthropicMessages(
  turns: readonly ChatTurn[],
): Array<{ role: 'user' | 'assistant'; content: AnthropicTextBlock[] }> {
  return turns.map((t) => {
    const block: AnthropicTextBlock = { type: 'text', text: t.content };
    if (t.cacheBreakpoint === true) block.cache_control = { type: 'ephemeral' };
    return { role: t.role, content: [block] };
  });
}

export function createAnthropicProvider(opts: AnthropicProviderOptions): ToolStreamingProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
  const now = opts.now ?? Date.now;
  const env = opts.env ?? {};

  /** One `POST /v1/messages` stream; `body` gets the model's max_tokens. */
  async function* run(
    modelId: string,
    bodyFor: (maxTokens: number) => Record<string, unknown>,
    signal: AbortSignal,
  ): AsyncIterable<ToolChatDelta> {
    // Stop pressed before anything went out: answer immediately rather than
    // spending a models lookup on a stream nobody is waiting for.
    if (signal.aborted) {
      yield { type: 'done', finish: 'cancelled' };
      return;
    }

    // Before the messages call, because Anthropic requires max_tokens in
    // the body. Cached after the first use of a model, and it never throws
    // for a network or API failure: it falls back rather than losing the
    // answer. An abort DOES propagate, so a cancelled stream never caches
    // the fallback as that model's real ceiling.
    let maxTokens: number;
    try {
      maxTokens = await resolveMaxOutputTokens(modelId, {
        apiKey: opts.apiKey,
        env,
        fetchImpl,
        baseUrl,
        anthropicVersion: ANTHROPIC_VERSION,
        signal,
      });
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        yield { type: 'done', finish: 'cancelled' };
        return;
      }
      throw err;
    }

    const networkError = (err: unknown): ProviderError =>
      new ProviderError('anthropic', networkMessage(err), { retryable: true, cause: err });
    const body = await openStream({
      provider: 'anthropic',
      fetchImpl,
      url: `${baseUrl}/v1/messages`,
      signal,
      now,
      networkError,
      headers: { 'content-type': 'application/json', 'x-api-key': opts.apiKey, 'anthropic-version': ANTHROPIC_VERSION },
      body: { model: modelId, max_tokens: maxTokens, stream: true, ...bodyFor(maxTokens) },
    });
    if (body === 'cancelled') {
      yield { type: 'done', finish: 'cancelled' };
      return;
    }

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let finish: 'stop' | 'length' = 'stop';
    let finished = false;
    let dataLines: string[] = [];
    /** Open tool_use blocks by content index: id, name and the JSON so far. */
    const openTools = new Map<number, { id: string; name: string; json: string }>();

    const applyUsage = (u: AnthropicUsage | undefined): boolean => {
      if (u === undefined) return false;
      if (typeof u.input_tokens === 'number') inputTokens = u.input_tokens;
      if (typeof u.output_tokens === 'number') outputTokens = u.output_tokens;
      if (typeof u.cache_read_input_tokens === 'number') {
        cacheReadTokens = u.cache_read_input_tokens;
      }
      if (typeof u.cache_creation_input_tokens === 'number') {
        cacheWriteTokens = u.cache_creation_input_tokens;
      }
      return true;
    };

    try {
      for await (const rawLine of readLines(body)) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

        if (line === '') {
          // Frame boundary: everything collected since the last blank line
          // is one event.
          if (dataLines.length === 0) continue;
          const payload = dataLines.join('\n');
          dataLines = [];
          if (payload === '[DONE]') continue;
          const event = parseEvent(payload);
          if (event === null) continue;

          if (event.type === 'error') {
            throw errorEventToProviderError(event);
          }
          if (event.type === 'message_start') {
            if (applyUsage(event.message?.usage)) {
              yield usageDelta();
            }
            continue;
          }
          if (event.type === 'content_block_start') {
            const block = event.content_block;
            if (
              block?.type === 'tool_use' &&
              typeof block.id === 'string' &&
              typeof block.name === 'string' &&
              typeof event.index === 'number'
            ) {
              openTools.set(event.index, { id: block.id, name: block.name, json: '' });
            }
            continue;
          }
          if (event.type === 'content_block_delta') {
            if (event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') {
              yield { type: 'text', text: event.delta.text };
            } else if (event.delta?.type === 'input_json_delta' && typeof event.index === 'number') {
              const open = openTools.get(event.index);
              if (open && typeof event.delta.partial_json === 'string') open.json += event.delta.partial_json;
            }
            continue;
          }
          if (event.type === 'content_block_stop') {
            const open = typeof event.index === 'number' ? openTools.get(event.index) : undefined;
            if (open) {
              openTools.delete(event.index!);
              yield { type: 'tool_call', call: { id: open.id, name: open.name, arguments: parseToolInput(open.json) } };
            }
            continue;
          }
          if (event.type === 'message_delta') {
            const stop = event.delta?.stop_reason;
            if (stop === 'max_tokens') finish = 'length';
            if (applyUsage(event.usage)) yield usageDelta();
            continue;
          }
          if (event.type === 'message_stop') {
            finished = true;
            yield { type: 'done', finish };
            return;
          }
          continue;
        }

        if (line.startsWith(':')) continue; // SSE comment / keep-alive
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).replace(/^ /, ''));
        }
        // `event:` and `id:` lines are ignored: the JSON payload carries
        // its own `type`, which is what this parser dispatches on.
      }
    } catch (err) {
      yield { type: 'done', finish: settleStreamError(err, signal, networkError) };
      return;
    }

    // The body ended without `message_stop`. undici raises on a premature
    // close, so this is a clean end of stream; close the iteration rather
    // than leaving the consumer waiting for a `done` that cannot arrive.
    if (!finished) yield { type: 'done', finish };

    function usageDelta(): ChatDelta {
      return {
        type: 'usage',
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
      };
    }
  }

  return {
    id: 'anthropic',
    async *stream(
      modelId: string,
      system: string,
      turns: readonly ChatTurn[],
      signal: AbortSignal,
    ): AsyncIterable<ChatDelta> {
      yield* withoutToolCalls(run(modelId, () => ({ system, messages: buildAnthropicMessages(turns) }), signal));
    },
    streamTools(
      modelId: string,
      system: string,
      transcript: readonly ToolTranscriptItem[],
      tools: readonly ToolDefinition[],
      signal: AbortSignal,
      options: ToolStreamOptions = {},
    ): AsyncIterable<ToolChatDelta> {
      return run(
        modelId,
        () => ({
          system,
          messages: buildAnthropicToolMessages(transcript),
          ...(tools.length
            ? {
                tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
                tool_choice: { type: options.toolChoice === 'none' ? 'none' : 'auto' },
              }
            : {}),
        }),
        signal,
      );
    },
  };
}

/** A tool's streamed input: `{}` when empty or unparseable, never a throw. */
function parseToolInput(json: string): ToolCall['arguments'] {
  if (json.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(json);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as ToolCall['arguments'])
      : {};
  } catch {
    return {};
  }
}

function parseEvent(payload: string): AnthropicStreamEvent | null {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed !== 'object' || parsed === null) return null;
    // Justified cast: the payload is Anthropic's SSE JSON, narrowed field by
    // field at every read site above rather than trusted wholesale.
    return parsed as AnthropicStreamEvent;
  } catch {
    return null;
  }
}

function errorEventToProviderError(event: AnthropicStreamEvent): ProviderError {
  const kind = event.error?.type ?? 'error';
  const message = event.error?.message ?? 'anthropic stream error';
  // `overloaded_error` is the streamed form of a 529, `api_error` of a 5xx.
  const retryable = kind === 'overloaded_error' || kind === 'api_error';
  return new ProviderError('anthropic', `anthropic ${kind}: ${message}`, { retryable });
}

function networkMessage(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err);
  return `Could not reach Anthropic: ${base}`;
}
