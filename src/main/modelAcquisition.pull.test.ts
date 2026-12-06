import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OLLAMA_ORIGIN, setOllamaOrigin } from './localOllama';
import { pullOllamaModel, type PullProgress } from './modelAcquisition';

function response(parts: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(new TextEncoder().encode(p));
      c.close();
    },
  });
  const r = new Response(body, { status });
  Object.defineProperty(r, 'url', { value: 'http://127.0.0.1:11434/api/pull' });
  return r;
}
const fail = (code: string) => new Error(code);
describe('pullOllamaModel (question filter download, increment 12)', () => {
  beforeEach(() => setOllamaOrigin(OLLAMA_ORIGIN));
  afterEach(() => setOllamaOrigin(null));
  it('pulls any tag it is handed with its own error type, and maps disk-full and a short stream', async () => {
    const bodies: unknown[] = [];
    const progress: PullProgress[] = [];
    const ok = (async (_u: Parameters<typeof fetch>[0], init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return response(['{"status":"pulling","completed":5,"total":10}\n{"status":"success"}\n']);
    }) as typeof fetch;
    await pullOllamaModel('qwen2.5:14b', (p) => progress.push(p), { transport: ok, timeoutMs: 1000, fail });
    expect(bodies).toEqual([{ model: 'qwen2.5:14b', stream: true, insecure: false }]);
    expect(progress).toEqual([{ status: 'pulling', completed: 5, total: 10 }]);
    await expect(
      pullOllamaModel('qwen2.5:14b', () => {}, {
        transport: (async () => response([], 507)) as typeof fetch,
        timeoutMs: 1000,
        fail,
      }),
    ).rejects.toThrow('model-download-disk-full');
    await expect(
      pullOllamaModel('qwen2.5:14b', () => {}, {
        transport: (async () => response(['{"status":"pulling"}\n'])) as typeof fetch,
        timeoutMs: 1000,
        fail,
      }),
    ).rejects.toThrow('model-download-incomplete');
    const cancelled = new AbortController();
    const reason = new Error('cancelled');
    cancelled.abort(reason);
    let sent = 0;
    await expect(
      pullOllamaModel('qwen2.5:14b', () => {}, {
        transport: (async () => {
          sent++;
          return response([]);
        }) as typeof fetch,
        timeoutMs: 1000,
        fail,
        signal: cancelled.signal,
      }),
    ).rejects.toBe(reason);
    expect(sent).toBe(0);
  });
});
