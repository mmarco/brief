/**
 * The stream plumbing both provider adapters share (task 13.2): the POST, the
 * abort rule (a Stop, before or during the stream, ends it as `cancelled`),
 * the failure rules (network, non-OK status with Retry-After, empty body,
 * mid-stream error) and the delta filter for callers that take no tool
 * calls. Each adapter keeps only its wire format and its own error text.
 */
import type { ChatDelta, ToolChatDelta } from './types.js';
import { isAbortError, isRetryableStatus, parseRetryAfter, ProviderError } from './types.js';

type ProviderId = ConstructorParameters<typeof ProviderError>[0];

/** The first 2,000 characters of an error body, or '' when it cannot be read. */
export async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return '';
  }
}

export interface OpenStream {
  provider: ProviderId;
  fetchImpl: typeof fetch;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  signal: AbortSignal;
  now: () => number;
  /** The provider's text for a request that never reached it. */
  networkError(err: unknown): ProviderError;
  /** 'error' for a loopback-only provider: a redirect must not carry the prompt off the Mac. */
  redirect?: RequestInit['redirect'];
}

/**
 * Send the streaming request. `cancelled` when Stop was pressed before or
 * while it went out; otherwise the response body, or a ProviderError that
 * says whether a retry may help.
 */
export async function openStream(o: OpenStream): Promise<ReadableStream<Uint8Array> | 'cancelled'> {
  let res: Response;
  try {
    res = await o.fetchImpl(o.url, {
      method: 'POST',
      headers: o.headers,
      body: JSON.stringify(o.body),
      signal: o.signal,
      ...(o.redirect ? { redirect: o.redirect } : {}),
    });
  } catch (err) {
    if (isAbortError(err) || o.signal.aborted) return 'cancelled';
    throw o.networkError(err);
  }
  if (!res.ok) {
    const text = await safeText(res);
    throw new ProviderError(o.provider, `${o.provider} ${res.status}: ${text}`, {
      status: res.status,
      retryable: isRetryableStatus(res.status),
      retryAfterMs: parseRetryAfter(res.headers.get('retry-after'), o.now()),
    });
  }
  if (res.body === null)
    throw new ProviderError(o.provider, `${o.provider} returned an empty body`, {
      status: res.status,
      retryable: true,
    });
  return res.body;
}

/**
 * A failure while reading the stream: `cancelled` for a Stop, the provider's
 * own error as it came, anything else as the provider's network error.
 */
export function settleStreamError(
  err: unknown,
  signal: AbortSignal,
  networkError: (err: unknown) => ProviderError,
): 'cancelled' {
  if (isAbortError(err) || signal.aborted) return 'cancelled';
  if (err instanceof ProviderError) throw err;
  throw networkError(err);
}

/** The plain chat stream: the same deltas without tool calls. */
export async function* withoutToolCalls(deltas: AsyncIterable<ToolChatDelta>): AsyncIterable<ChatDelta> {
  for await (const delta of deltas) if (delta.type !== 'tool_call' && delta.type !== 'reasoning_replay') yield delta;
}
