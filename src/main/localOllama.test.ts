import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { localOllamaRequest, ollamaOrigin, OLLAMA_ORIGIN, setOllamaOrigin, userOllamaOrigin } from './localOllama';

class Coded extends Error {}
const fail = (code: string) => new Coded(code);
function response(body: unknown, init: { url?: string; redirected?: boolean; status?: number } = {}): Response {
  const r = new Response(JSON.stringify(body), { status: init.status ?? 200 });
  Object.defineProperty(r, 'url', { value: init.url ?? `${OLLAMA_ORIGIN}/api/chat` });
  Object.defineProperty(r, 'redirected', { value: init.redirected ?? false });
  return r;
}
describe('localOllamaRequest', () => {
  beforeEach(() => setOllamaOrigin(OLLAMA_ORIGIN));
  afterEach(() => setOllamaOrigin(null));
  it('calls only the fixed loopback origin with no redirects and no credentials', async () => {
    const transport = vi.fn(async (..._args: Parameters<typeof fetch>) => response({ ok: 1 }));
    const out = await localOllamaRequest('/api/chat', { method: 'POST' }, { transport, deadlineMs: 1000, fail });
    expect(out).toEqual({ status: 200, ok: true, payload: { ok: 1 } });
    const [url, init] = transport.mock.calls[0]!;
    expect(url).toBe('http://127.0.0.1:11434/api/chat');
    expect(init).toMatchObject({ redirect: 'error', credentials: 'omit' });
  });
  it('rejects a redirected response and a response from another origin', async () => {
    await expect(
      localOllamaRequest(
        '/api/chat',
        {},
        { transport: async () => response({}, { redirected: true }), deadlineMs: 1000, fail },
      ),
    ).rejects.toThrow('local-model-redirect');
    await expect(
      localOllamaRequest(
        '/api/chat',
        {},
        { transport: async () => response({}, { url: 'https://example.com/api/chat' }), deadlineMs: 1000, fail },
      ),
    ).rejects.toThrow('local-model-redirect');
  });
  it('maps a non-object body and a network failure to stable codes', async () => {
    await expect(
      localOllamaRequest('/x', {}, { transport: async () => response([1, 2]), deadlineMs: 1000, fail }),
    ).rejects.toThrow('invalid-model-response');
    await expect(
      localOllamaRequest(
        '/x',
        {},
        {
          transport: async () => {
            throw new TypeError('ECONNREFUSED');
          },
          deadlineMs: 1000,
          fail,
        },
      ),
    ).rejects.toThrow('local-model-unavailable');
  });
  it('honors the deadline and the caller abort', async () => {
    const hang = (_url: unknown, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
    await expect(
      localOllamaRequest('/x', {}, { transport: hang as typeof fetch, deadlineMs: 20, fail }),
    ).rejects.toThrow('local-model-timeout');
    const controller = new AbortController();
    const reason = new Error('superseded');
    const pending = localOllamaRequest(
      '/x',
      {},
      { transport: hang as typeof fetch, deadlineMs: 10_000, fail, signal: controller.signal },
    );
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
  });
  it('with a null deadline, waits past any timer and ends only on an answer or the caller abort', async () => {
    vi.useFakeTimers();
    try {
      let answer: (r: Response) => void = () => undefined;
      const slow = ((_url: unknown, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          answer = resolve;
          init?.signal?.addEventListener('abort', () => reject(init.signal!.reason));
        })) as typeof fetch;
      const pending = localOllamaRequest('/api/generate', {}, { transport: slow, deadlineMs: null, fail });
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      answer(response({ done: true }));
      await expect(pending).resolves.toMatchObject({ payload: { done: true } });
      const controller = new AbortController();
      const reason = new Error('cancelled');
      const hung = localOllamaRequest(
        '/api/generate',
        {},
        { transport: slow, deadlineMs: null, fail, signal: controller.signal },
      );
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      controller.abort(reason);
      await expect(hung).rejects.toBe(reason);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it('talks to the resolved origin: the option first, then the current one, and checks the answer came from it', async () => {
    const transport = vi.fn(async (url: Parameters<typeof fetch>[0]) => response({ ok: 1 }, { url: String(url) }));
    await localOllamaRequest(
      '/api/version',
      {},
      { transport, deadlineMs: 1000, fail, origin: 'http://127.0.0.1:50001' },
    );
    expect(transport.mock.calls[0]![0]).toBe('http://127.0.0.1:50001/api/version');
    setOllamaOrigin('http://127.0.0.1:50002');
    expect(ollamaOrigin()).toBe('http://127.0.0.1:50002');
    await localOllamaRequest('/api/tags', {}, { transport, deadlineMs: 1000, fail });
    expect(transport.mock.calls[1]![0]).toBe('http://127.0.0.1:50002/api/tags');
    await expect(
      localOllamaRequest(
        '/api/tags',
        {},
        { transport: async () => response({}, { url: `${OLLAMA_ORIGIN}/api/tags` }), deadlineMs: 1000, fail },
      ),
    ).rejects.toThrow('local-model-redirect');
  });
  it('without a runtime origin, fails as unavailable and calls nothing', async () => {
    setOllamaOrigin(null);
    const transport = vi.fn(async () => response({}));
    await expect(localOllamaRequest('/api/version', {}, { transport, deadlineMs: 1000, fail })).rejects.toThrow(
      'local-model-unavailable',
    );
    expect(transport).not.toHaveBeenCalled();
  });
  it('accepts only a 127.0.0.1 http origin', async () => {
    const transport = vi.fn(async () => response({}));
    for (const origin of [
      'http://localhost:11434',
      'http://10.0.0.5:11434',
      'https://127.0.0.1:11434',
      'http://127.0.0.1:11434/api',
      'http://127.0.0.1.example.com:11434',
      'http://127.0.0.1',
    ]) {
      await expect(
        localOllamaRequest('/api/version', {}, { transport, deadlineMs: 1000, fail, origin }),
      ).rejects.toThrow('local-model-unavailable');
      expect(() => setOllamaOrigin(origin)).toThrow('invalid-ollama-origin');
    }
    expect(transport).not.toHaveBeenCalled();
    expect(ollamaOrigin()).toBe(OLLAMA_ORIGIN);
  });
});

describe('userOllamaOrigin (BRIEF_OLLAMA_ORIGIN, test builds only)', () => {
  const stub = 'http://127.0.0.1:43210';
  it('is the standard address without the override', () => {
    expect(userOllamaOrigin({}, true)).toBe(OLLAMA_ORIGIN);
    expect(userOllamaOrigin({ BRIEF_OLLAMA_ORIGIN: '  ' }, true)).toBe(OLLAMA_ORIGIN);
  });
  it('uses a loopback override in a build with development switches', () => {
    expect(userOllamaOrigin({ BRIEF_OLLAMA_ORIGIN: stub }, true)).toBe(stub);
  });
  it('ignores the override in a build without development switches', () => {
    expect(userOllamaOrigin({ BRIEF_OLLAMA_ORIGIN: stub }, false)).toBe(OLLAMA_ORIGIN);
    expect(userOllamaOrigin({ BRIEF_OLLAMA_ORIGIN: 'http://10.0.0.5:11434' }, false)).toBe(OLLAMA_ORIGIN);
  });
  it('refuses an override that is not a 127.0.0.1 http origin, so a test never reaches a real Ollama', () => {
    for (const value of ['http://10.0.0.5:11434', 'http://localhost:43210', 'https://127.0.0.1:43210', `${stub}/api`])
      expect(() => userOllamaOrigin({ BRIEF_OLLAMA_ORIGIN: value }, true)).toThrow('invalid-ollama-origin');
  });
});
