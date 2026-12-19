/**
 * The streaming provider contract (docs/designs/search-ask-chats.md §1.3).
 *
 * One adapter file per provider, one id each.
 *
 *   router.stream(req, signal)
 *     └─▶ StreamingProvider.stream(modelId, system, turns, signal)
 *           └─▶ AsyncIterable<ChatDelta>   text · usage · done
 *
 * A provider NEVER throws for an aborted request: it ends the iteration with
 * `{type:'done', finish:'cancelled'}`. Every other failure is a ProviderError,
 * which is what the router's one-retry rule (D56) reads.
 */

export type ProviderId = 'llamacpp' | 'ollama' | 'anthropic' | 'llmapi' | 'openrouter' | 'openai';

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  /** Anthropic only: cache_control on this turn's last block (D62). */
  cacheBreakpoint?: boolean | undefined;
}

export type ChatDelta =
  | { type: 'text'; text: string }
  | {
      type: 'usage';
      inputTokens: number;
      outputTokens: number;
      cacheReadTokens: number;
      cacheWriteTokens: number;
    }
  | { type: 'done'; finish: 'stop' | 'length' | 'cancelled' };

export interface StreamingProvider {
  readonly id: ProviderId;
  stream(modelId: string, system: string, turns: readonly ChatTurn[], signal: AbortSignal): AsyncIterable<ChatDelta>;
}

// --- Tool calling (openspec mcp-tool-ask) ---------------------------------
//
//   Ask runner ─▶ ToolStreamingProvider.streamTools(model, system, transcript, tools, signal)
//                  └─▶ AsyncIterable<ToolChatDelta>   text · tool_call · usage · done
//
// The transcript is provider-neutral; each adapter converts it at its edge
// (Anthropic tool_use/tool_result blocks, OpenAI-format tool_calls/role 'tool').

/** One tool as the model sees it. `inputSchema` is JSON Schema. */
export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** A tool the model asked to run. `id` pairs it with its result. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /**
   * Opaque provider data sent back with this call in the same answer, such as
   * a thinking model's reasoning signature (openaiChat.ts, design D3). Only
   * the adapter that set it reads it; it is never persisted.
   */
  replay?: Readonly<Record<string, unknown>> | undefined;
}

export type ToolTranscriptItem =
  | { role: 'user'; content: string; cacheBreakpoint?: boolean | undefined }
  | {
      role: 'assistant';
      content: string;
      toolCalls?: readonly ToolCall[] | undefined;
      /** OpenRouter reasoning for tool continuation within this answer. Never persisted. */
      reasoningReplay?: ReasoningReplay | undefined;
    }
  | {
      role: 'tool';
      toolCallId: string;
      name: string;
      content: string;
      isError?: boolean | undefined;
      /** Anthropic only: cache_control on this result (the newest round). */
      cacheBreakpoint?: boolean | undefined;
    };

export type ReasoningReplay = { reasoning_details: readonly unknown[] } | { reasoning: string };

export type ToolChatDelta =
  ChatDelta | { type: 'tool_call'; call: ToolCall } | { type: 'reasoning_replay'; replay: ReasoningReplay };

export interface ToolStreamOptions {
  /** 'none' asks for a final answer without tools (the tool-limit round). */
  toolChoice?: 'auto' | 'none' | undefined;
  /** LLM API only: sent as `reasoning_effort` (benchmark-fast-ask-models D3). Other providers ignore it. */
  reasoningEffort?: string | undefined;
}

export interface ToolStreamingProvider extends StreamingProvider {
  streamTools(
    modelId: string,
    system: string,
    transcript: readonly ToolTranscriptItem[],
    tools: readonly ToolDefinition[],
    signal: AbortSignal,
    options?: ToolStreamOptions,
  ): AsyncIterable<ToolChatDelta>;
}

export interface ProviderErrorInit {
  /** null for a network failure or a refused connection. */
  status?: number | null;
  /** 429, 529, 5xx, network (D56). */
  retryable?: boolean;
  /** From Retry-After, already in ms. The router caps it at 10 s. */
  retryAfterMs?: number | null;
  cause?: unknown;
}

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly status: number | null;
  readonly retryable: boolean;
  readonly retryAfterMs: number | null;

  constructor(provider: ProviderId, message: string, init: ProviderErrorInit = {}) {
    super(message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = 'ProviderError';
    this.provider = provider;
    this.status = init.status ?? null;
    this.retryable = init.retryable ?? false;
    this.retryAfterMs = init.retryAfterMs ?? null;
  }
}

/** 429 (rate limit), 529 (overloaded) and every 5xx are worth one retry (D56). */
export function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 529 || status >= 500;
}

/**
 * `Retry-After` in ms, from either form (delta-seconds or an HTTP date), or
 * null when the header is absent or unparseable. Never negative.
 */
export function parseRetryAfter(header: string | null, nowMs: number): number | null {
  if (header === null) return null;
  const raw = header.trim();
  if (raw === '') return null;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - nowMs);
}

// ─── Max output tokens ────────────────────────────────────────────────────
//
// Anthropic REQUIRES max_tokens on every call, and D54/D68 say Brief never
// caps it below the model's own maximum: each call asks for the model's max
// output.
//
// The number is READ FROM THE API, not hardcoded. There used to be a table
// here (`claude-opus-5`/`claude-sonnet-5` → 128_000) copied from a cached
// API reference, carrying a CONFIRM-BEFORE-SHIP warning because a copied
// constant cannot tell you when it goes stale. Wrong in one direction is a
// 400 on every call, which is loud; wrong in the other silently truncates
// answers at our number while the UI blames the model. So the ceiling now
// comes from `GET /v1/models/{id}` → `max_tokens`, and there is no table to
// drift.
//
// Cost: one extra request the first time a model is used in a process. The
// answer is cached for the process lifetime, failures included, so a models
// endpoint that is down costs one lookup rather than one per call.
//
// Values this large want a streaming request so the response cannot hit an
// HTTP timeout. Ask streams. Briefs go through the non-streaming complete()
// path, where max_tokens is only a ceiling and the prompt asks for 1-2
// sentences.

/**
 * Asked for when the API cannot be reached, or names no ceiling — a model
 * released after this build, a network failure, a bad key. Deliberately
 * generous rather than accurate: it is a ceiling, not a target, and being
 * conservative here truncates real answers.
 */
export const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;

export interface MaxOutputEnv {
  /** Dev override, e.g. to keep a local experiment cheap. */
  BRIEF_LLM_MAX_OUTPUT?: string | undefined;
}

/** Parsed override, or null when unset or not a positive integer. */
function overrideMaxOutput(env: MaxOutputEnv): number | null {
  const raw = env.BRIEF_LLM_MAX_OUTPUT;
  if (raw === undefined || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n > 0 ? n : null;
}

/**
 * modelId → the ceiling the API reported, or the fallback when it could not
 * be read. Process-lifetime: a model's maximum does not change mid-run, and
 * caching the failures is what stops a dead endpoint costing a request per
 * call. `resetMaxOutputCache` exists so tests do not leak into each other.
 */
const maxOutputCache = new Map<string, number>();

export function resetMaxOutputCache(): void {
  maxOutputCache.clear();
}

export interface MaxOutputLookup {
  apiKey: string;
  env?: MaxOutputEnv | undefined;
  fetchImpl?: typeof fetch | undefined;
  /** Same origin the messages call uses, no trailing slash. */
  baseUrl: string;
  anthropicVersion: string;
  /** The stream's signal: an abort here must not be mistaken for a failure. */
  signal?: AbortSignal | undefined;
}

/**
 * The model's own maximum output, from the Models API.
 *
 * Does not throw for a network or API failure: those must not kill a stream
 * that would otherwise have worked, so every such path returns
 * DEFAULT_MAX_OUTPUT_TOKENS. An ABORT is different and DOES propagate —
 * caching the fallback because the user pressed Stop would pin that model to
 * 32,000 for the rest of the process, and the next real call would silently
 * ask for far less than the model allows. The override short-circuits before
 * any request, so a dev cap still costs nothing.
 */
export async function resolveMaxOutputTokens(modelId: string, opts: MaxOutputLookup): Promise<number> {
  const override = overrideMaxOutput(opts.env ?? {});
  if (override !== null) return override;

  const cached = maxOutputCache.get(modelId);
  if (cached !== undefined) return cached;

  // Throws on abort; the caller turns that into a cancelled stream. Nothing
  // is written to the cache on that path.
  const resolved = await readMaxOutputFromApi(modelId, opts);
  maxOutputCache.set(modelId, resolved);
  return resolved;
}

async function readMaxOutputFromApi(modelId: string, opts: MaxOutputLookup): Promise<number> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  try {
    const res = await fetchImpl(`${opts.baseUrl}/v1/models/${encodeURIComponent(modelId)}`, {
      method: 'GET',
      headers: {
        'x-api-key': opts.apiKey,
        'anthropic-version': opts.anthropicVersion,
      },
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    });
    if (!res.ok) {
      console.warn(
        `[llm] models lookup for ${modelId} returned ${res.status}; asking for ${DEFAULT_MAX_OUTPUT_TOKENS}`,
      );
      return DEFAULT_MAX_OUTPUT_TOKENS;
    }
    const parsed: unknown = await res.json();
    const max =
      parsed !== null && typeof parsed === 'object' ? (parsed as { max_tokens?: unknown }).max_tokens : undefined;
    if (typeof max === 'number' && Number.isInteger(max) && max > 0) return max;
    console.warn(`[llm] models lookup for ${modelId} named no max_tokens; asking for ${DEFAULT_MAX_OUTPUT_TOKENS}`);
    return DEFAULT_MAX_OUTPUT_TOKENS;
  } catch (err) {
    // An abort is the user, not a failure. Re-throw so the caller ends the
    // stream as cancelled and NOTHING is cached: swallowing this would pin
    // the model at the fallback for the life of the process.
    if (isAbortError(err) || opts.signal?.aborted === true) throw err;
    console.warn(
      `[llm] models lookup for ${modelId} failed (${err instanceof Error ? err.message : String(err)}); asking for ${DEFAULT_MAX_OUTPUT_TOKENS}`,
    );
    return DEFAULT_MAX_OUTPUT_TOKENS;
  }
}

// ─── Line framing ─────────────────────────────────────────────────────────

/**
 * Split a response body into lines on '\n' ONLY.
 *
 * NEVER use `node:readline` here (CLAUDE.md): readline also breaks on U+2028
 * and U+2029, which JSON leaves unescaped inside strings. One iMessage
 * containing either split a helper's JSON response in two and hung the
 * request for months. The OpenAI-format and Anthropic SSE carry model text,
 * so both can contain those characters.
 *
 * TextDecoder with `{stream: true}` also keeps a multi-byte character that
 * straddles two chunks intact.
 */
export async function* readLines(body: NonNullable<Response['body']>): AsyncGenerator<string, void, void> {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        yield buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        nl = buf.indexOf('\n');
      }
    }
    buf += decoder.decode();
    if (buf !== '') yield buf;
  } finally {
    reader.releaseLock();
  }
}

/** True when the failure is the caller's own abort, not a provider fault. */
export function isAbortError(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError');
}
