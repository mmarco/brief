import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  ProviderError,
  isAbortError,
  isRetryableStatus,
  parseRetryAfter,
  readLines,
  resetMaxOutputCache,
  resolveMaxOutputTokens,
} from './types.js';

function bodyOf(chunks: Array<string | Uint8Array>): NonNullable<Response['body']> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) {
        controller.enqueue(typeof c === 'string' ? enc.encode(c) : c);
      }
      controller.close();
    },
  });
}

async function linesOf(chunks: Array<string | Uint8Array>): Promise<string[]> {
  const out: string[] = [];
  for await (const line of readLines(bodyOf(chunks))) out.push(line);
  return out;
}

describe('readLines', () => {
  it('splits on \\n only — U+2028 and U+2029 stay inside the line', async () => {
    // The whole reason this helper exists instead of node:readline: readline
    // treats both of these as line terminators and would cut a JSON string
    // in half (CLAUDE.md, the imsg hang).
    const payload = '{"text":"a b c"}\n{"done":true}\n';
    expect(await linesOf([payload])).toEqual(['{"text":"a b c"}', '{"done":true}']);
  });

  it('reassembles a line split across chunks', async () => {
    expect(await linesOf(['{"a":', '1}\n{"b"', ':2}\n'])).toEqual(['{"a":1}', '{"b":2}']);
  });

  it('reassembles a multi-byte character split across chunks', async () => {
    const bytes = new TextEncoder().encode('héllo\n');
    // 'é' is two bytes; cut between them.
    const cut = 2;
    expect(await linesOf([bytes.slice(0, cut), bytes.slice(cut)])).toEqual(['héllo']);
  });

  it('yields a final line with no trailing newline', async () => {
    expect(await linesOf(['a\nb'])).toEqual(['a', 'b']);
  });

  it('keeps the \\r of a CRLF line for the caller to strip', async () => {
    expect(await linesOf(['a\r\nb\r\n'])).toEqual(['a\r', 'b\r']);
  });

  it('yields nothing for an empty body', async () => {
    expect(await linesOf([])).toEqual([]);
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-09-15T12:00:00Z');

  it('reads delta-seconds', () => {
    expect(parseRetryAfter('2', now)).toBe(2000);
    expect(parseRetryAfter(' 30 ', now)).toBe(30_000);
  });

  it('reads an HTTP date, clamped at zero', () => {
    expect(parseRetryAfter('Tue, 15 Sep 2026 12:00:05 GMT', now)).toBe(5000);
    expect(parseRetryAfter('Tue, 15 Sep 2026 11:59:00 GMT', now)).toBe(0);
  });

  it('returns null for a missing or unparseable header', () => {
    expect(parseRetryAfter(null, now)).toBeNull();
    expect(parseRetryAfter('', now)).toBeNull();
    expect(parseRetryAfter('soon', now)).toBeNull();
  });
});

describe('isRetryableStatus', () => {
  it('covers 429, 529 and 5xx only (D56)', () => {
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(529)).toBe(true);
    expect(isRetryableStatus(500)).toBe(true);
    expect(isRetryableStatus(503)).toBe(true);
    expect(isRetryableStatus(400)).toBe(false);
    expect(isRetryableStatus(401)).toBe(false);
    expect(isRetryableStatus(404)).toBe(false);
  });
});

describe('resolveMaxOutputTokens', () => {
  const LOOKUP = {
    apiKey: 'sk-test',
    baseUrl: 'https://api.anthropic.com',
    anthropicVersion: '2023-06-01',
  };

  /** A Models API double: records its calls, answers with `body`. */
  function modelsApi(body: unknown, init: { status?: number } = {}): { fetchImpl: typeof fetch; calls: string[] } {
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request, reqInit?: RequestInit) => {
      calls.push(String(url));
      void reqInit;
      return new Response(JSON.stringify(body), {
        status: init.status ?? 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  }

  beforeEach(() => resetMaxOutputCache());

  it('reads the ceiling from GET /v1/models/{id} rather than a hardcoded table', async () => {
    const { fetchImpl, calls } = modelsApi({ id: 'claude-sonnet-5', max_tokens: 128_000 });
    expect(await resolveMaxOutputTokens('claude-sonnet-5', { ...LOOKUP, fetchImpl })).toBe(128_000);
    expect(calls).toEqual(['https://api.anthropic.com/v1/models/claude-sonnet-5']);
  });

  it('asks once per model per process, then serves the cache', async () => {
    const { fetchImpl, calls } = modelsApi({ max_tokens: 64_000 });
    await resolveMaxOutputTokens('claude-opus-5', { ...LOOKUP, fetchImpl });
    await resolveMaxOutputTokens('claude-opus-5', { ...LOOKUP, fetchImpl });
    expect(calls).toHaveLength(1);
  });

  it('falls back and does NOT re-ask when the lookup fails', async () => {
    // A dead endpoint must cost one request per process, not one per call.
    const calls: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      calls.push(String(url));
      throw new Error('network down');
    }) as unknown as typeof fetch;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(await resolveMaxOutputTokens('claude-sonnet-5', { ...LOOKUP, fetchImpl })).toBe(DEFAULT_MAX_OUTPUT_TOKENS);
    expect(await resolveMaxOutputTokens('claude-sonnet-5', { ...LOOKUP, fetchImpl })).toBe(DEFAULT_MAX_OUTPUT_TOKENS);
    expect(calls).toHaveLength(1);
    warn.mockRestore();
  });

  it('falls back on a non-ok status and on a response naming no max_tokens', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const notFound = modelsApi({ error: 'not_found' }, { status: 404 });
    expect(await resolveMaxOutputTokens('claude-gone-9', { ...LOOKUP, ...notFound })).toBe(DEFAULT_MAX_OUTPUT_TOKENS);

    resetMaxOutputCache();
    const silent = modelsApi({ id: 'claude-quiet-9' });
    expect(await resolveMaxOutputTokens('claude-quiet-9', { ...LOOKUP, ...silent })).toBe(DEFAULT_MAX_OUTPUT_TOKENS);

    expect(DEFAULT_MAX_OUTPUT_TOKENS).toBe(32_000);
    warn.mockRestore();
  });

  it('honors BRIEF_LLM_MAX_OUTPUT without asking the API at all', async () => {
    const { fetchImpl, calls } = modelsApi({ max_tokens: 128_000 });
    expect(
      await resolveMaxOutputTokens('claude-opus-5', {
        ...LOOKUP,
        fetchImpl,
        env: { BRIEF_LLM_MAX_OUTPUT: '4096' },
      }),
    ).toBe(4096);
    // The override short-circuits: a dev cap costs no request.
    expect(calls).toEqual([]);
  });

  it('ignores a bad override and falls through to the API', async () => {
    for (const bad of ['lots', '0']) {
      resetMaxOutputCache();
      const { fetchImpl } = modelsApi({ max_tokens: 128_000 });
      expect(
        await resolveMaxOutputTokens('claude-opus-5', {
          ...LOOKUP,
          fetchImpl,
          env: { BRIEF_LLM_MAX_OUTPUT: bad },
        }),
      ).toBe(128_000);
    }
  });
});

describe('ProviderError', () => {
  it('defaults to a non-retryable failure with no status', () => {
    const err = new ProviderError('llamacpp', 'boom');
    expect(err.provider).toBe('llamacpp');
    expect(err.status).toBeNull();
    expect(err.retryable).toBe(false);
    expect(err.retryAfterMs).toBeNull();
    expect(err).toBeInstanceOf(Error);
  });

  it('carries status, retryability and Retry-After', () => {
    const err = new ProviderError('anthropic', 'rate limited', {
      status: 429,
      retryable: true,
      retryAfterMs: 3000,
    });
    expect(err.status).toBe(429);
    expect(err.retryable).toBe(true);
    expect(err.retryAfterMs).toBe(3000);
  });
});

describe('isAbortError', () => {
  it('recognizes an abort by name, not by message', () => {
    const abort = new Error('The operation was aborted');
    abort.name = 'AbortError';
    expect(isAbortError(abort)).toBe(true);
    expect(isAbortError(new Error('aborted'))).toBe(false);
  });
});
