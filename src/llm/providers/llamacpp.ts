/**
 * llama.cpp's `llama-server` (PrismML fork, serving Ternary Bonsai 2 27B):
 * `POST /v1/chat/completions` with `stream: true`, plain `fetch` against a
 * loopback address (openspec replace-ollama-ask-with-bonsai). The wire format
 * itself (messages, SSE chunks, tool-call accumulation) lives in
 * openaiChat.ts, shared with the llmapi.ai gateway (add-llmapi-ask-backend);
 * this file keeps what is llama-server's own.
 *
 * The request follows the fork's KNOWN_ISSUES: exactly one system message,
 * first; `"{}"` for a call without arguments; earlier reasoning never replayed
 * (no replay capture); `reasoning_effort: 'medium'` (`high` is an HTTP 500,
 * `xhigh` loops more). NO `max_tokens` (D46, D54): Brief does not cap the
 * output.
 *
 * Loopback only (B2): any other host is refused before a request, and a
 * redirect fails the request, so the local backend can never become a
 * network route (core rule 1).
 */

import type { LocalAskStatus } from '../../shared/web/askBackends.js';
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

export const DEFAULT_LLAMACPP_URL = 'http://127.0.0.1:8080';
export const LLAMACPP_NOT_RUNNING = 'llama-server is not running on this computer';
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);
/** Settings' status check gives up after this long (B7). */
export const HEALTH_DEADLINE_MS = 3_000;

/** The model card's thinking-mode sampling (Bonsai 2 27B). */
const SAMPLING = { temperature: 1.0, top_p: 0.95, top_k: 20, min_p: 0.05 } as const;
const REASONING_EFFORT = 'medium';

export interface LlamaCppProviderOptions {
  baseUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => number) | undefined;
}

/** The base URL, or a refusal when it is not a loopback http(s) address. */
export function loopbackBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ProviderError('llamacpp', `llama-server address is not a URL: ${raw}`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !LOOPBACK_HOSTS.has(url.hostname)) {
    throw new ProviderError(
      'llamacpp',
      `llama-server must run on this computer (127.0.0.1, localhost or ::1), not ${url.host}`,
    );
  }
  return raw.replace(/\/+$/, '');
}

/**
 * The address Ask's local backend uses (self-contained-mac-install D5): Brief's own llama-server when it runs (the
 * manager's `baseUrl()`), else `BRIEF_LLM_LLAMACPP_URL`, which keeps naming a server the user runs, else the default.
 */
export function resolveLlamaCppUrl(
  managed: string | null,
  env: { BRIEF_LLM_LLAMACPP_URL?: string | undefined },
): string {
  if (managed !== null) return managed;
  const configured = env.BRIEF_LLM_LLAMACPP_URL?.trim();
  return configured ? configured : DEFAULT_LLAMACPP_URL;
}

/** The neutral transcript as OpenAI chat messages: one system message, first. */
export const buildLlamaCppMessages = buildChatMessages;

export function createLlamaCppProvider(opts: LlamaCppProviderOptions = {}): ToolStreamingProvider {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const rawBase = opts.baseUrl ?? DEFAULT_LLAMACPP_URL;
  const now = opts.now ?? Date.now;

  async function* run(body: Record<string, unknown>, signal: AbortSignal): AsyncIterable<ToolChatDelta> {
    const baseUrl = loopbackBaseUrl(rawBase);
    yield* streamChatCompletion({
      provider: 'llamacpp',
      fetchImpl,
      url: `${baseUrl}/v1/chat/completions`,
      signal,
      now,
      redirect: 'error',
      networkError: (err: unknown): ProviderError => connectError(err, baseUrl),
      errorLabel: 'llama-server',
      headers: { 'content-type': 'application/json' },
      body: { reasoning_effort: REASONING_EFFORT, ...SAMPLING, ...body },
    });
  }

  return {
    id: 'llamacpp',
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
        },
        signal,
      );
    },
  };
}

/**
 * Settings' status line (B7): `GET /health` answers 200 when the model is
 * loaded and 503 while it loads; anything else, including a refused
 * connection, a timeout or a non-loopback address, is `not-running`.
 */
export async function probeLlamaServer(
  opts: { baseUrl?: string | undefined; fetchImpl?: typeof fetch | undefined; deadlineMs?: number | undefined } = {},
): Promise<LocalAskStatus> {
  let baseUrl: string;
  try {
    baseUrl = loopbackBaseUrl(opts.baseUrl ?? DEFAULT_LLAMACPP_URL);
  } catch {
    return 'not-running';
  }
  try {
    const res = await (opts.fetchImpl ?? fetch)(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(opts.deadlineMs ?? HEALTH_DEADLINE_MS),
      redirect: 'error',
    });
    if (res.status === 200) return 'ready';
    if (res.status === 503) return 'loading';
    return 'not-running';
  } catch {
    return 'not-running';
  }
}

function connectError(err: unknown, baseUrl: string): ProviderError {
  const refused = errnoOf(err) === 'ECONNREFUSED';
  const message = refused
    ? LLAMACPP_NOT_RUNNING
    : `Could not reach llama-server at ${baseUrl}: ${err instanceof Error ? err.message : String(err)}`;
  return new ProviderError('llamacpp', message, { retryable: true, cause: err });
}

function errnoOf(err: unknown): string | null {
  if (!(err instanceof Error)) return null;
  // undici wraps the socket error: `TypeError: fetch failed` with the real
  // errno on `.cause`.
  const code = codeOf((err as { cause?: unknown }).cause) ?? codeOf(err);
  if (code !== null) return code;
  return err.message.includes('ECONNREFUSED') ? 'ECONNREFUSED' : null;
}

function codeOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || !('code' in value)) return null;
  const code: unknown = (value as { code: unknown }).code;
  return typeof code === 'string' ? code : null;
}
