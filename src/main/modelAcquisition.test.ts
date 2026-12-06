import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OLLAMA_ORIGIN, setOllamaOrigin } from './localOllama';
import { EMBEDDING_MODELS, type EmbeddingModelId } from '../shared/web/embeddingModels';
import { EmbeddingUnavailable, type VerifiedEmbeddingModel } from './localEmbedding';
import { ModelAcquisition } from './modelAcquisition';

const id: EmbeddingModelId = 'nomic-embed-text-v1.5';
const verified: VerifiedEmbeddingModel = {
  id,
  digest: EMBEDDING_MODELS[id].manifestSha256,
  dimensions: 768,
  contextLength: 2048,
  runtimeVersion: '0.23.2',
};
function response(parts: string[], status = 200, url = 'http://127.0.0.1:11434/api/pull'): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(new TextEncoder().encode(part));
      controller.close();
    },
  });
  const result = new Response(body, { status });
  Object.defineProperty(result, 'url', { value: url });
  return result;
}
describe('explicit model acquisition', () => {
  beforeEach(() => setOllamaOrigin(OLLAMA_ORIGIN));
  afterEach(() => setOllamaOrigin(null));
  it('parses fragmented progress and verifies only after success', async () => {
    const progress: string[] = [],
      bodies: unknown[] = [];
    let checked = 0;
    const transport = (async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return response(['{"status":"pulling","completed":', '10,"total":100}\n{"status":"succ', 'ess"}\n']);
    }) as typeof fetch;
    const result = await new ModelAcquisition({
      transport,
      verify: async () => {
        checked++;
        return verified;
      },
    }).downloadAndUse(id, (p) => progress.push(p.status));
    expect(result).toEqual(verified);
    expect(checked).toBe(1);
    expect(progress).toEqual(['pulling']);
    expect(bodies).toEqual([{ model: 'nomic-embed-text:v1.5', stream: true, insecure: false }]);
  });
  it('can use an installed compatible model without any download request', async () => {
    let called = 0;
    const transport = (async () => {
      called++;
      throw Error('must not download');
    }) as typeof fetch;
    await expect(new ModelAcquisition({ transport, verify: async () => verified }).useInstalled(id)).resolves.toEqual(
      verified,
    );
    expect(called).toBe(0);
  });
  it('rejects an error at HTTP 200, short stream, malformed data and a redirect', async () => {
    for (const parts of [['{"error":"no disk"}\n'], ['{"status":"pulling"}\n'], ['not json\n']]) {
      const transport = (async () => response(parts)) as typeof fetch;
      await expect(
        new ModelAcquisition({ transport, verify: async () => verified }).downloadAndUse(id, () => {}),
      ).rejects.toBeInstanceOf(EmbeddingUnavailable);
    }
    const transport = (async () =>
      response(['{"status":"success"}\n'], 200, 'https://remote.test/pull')) as typeof fetch;
    await expect(
      new ModelAcquisition({ transport, verify: async () => verified }).downloadAndUse(id, () => {}),
    ).rejects.toThrow('redirect');
  });
  it('classifies local disk and permission failures without exposing daemon text', async () => {
    for (const [raw, code] of [
      ['{"error":"no space left on device"}\n', 'model-download-disk-full'],
      ['{"error":"permission denied reading blobs"}\n', 'model-download-permission-denied'],
    ] as const) {
      const transport = (async () => response([raw])) as typeof fetch;
      await expect(
        new ModelAcquisition({ transport, verify: async () => verified }).downloadAndUse(id, () => {}),
      ).rejects.toThrow(code);
    }
  });
  it('does not activate after verification rejects a changed digest', async () => {
    const transport = (async () => response(['{"status":"success"}\n'])) as typeof fetch;
    await expect(
      new ModelAcquisition({
        transport,
        verify: async () => {
          throw new EmbeddingUnavailable('local-model-identity-changed');
        },
      }).downloadAndUse(id, () => {}),
    ).rejects.toThrow('identity-changed');
  });
  it('sends nothing when already cancelled', async () => {
    let calls = 0;
    const controller = new AbortController();
    controller.abort('cancelled');
    const transport = (async () => {
      calls++;
      throw Error('called');
    }) as typeof fetch;
    await expect(
      new ModelAcquisition({ transport, verify: async () => verified }).downloadAndUse(id, () => {}, controller.signal),
    ).rejects.toBeDefined();
    expect(calls).toBe(0);
  });
  it('starts the runtime on Download and use and pulls into that runtime (D4)', async () => {
    const urls: string[] = [];
    const transport = (async (url: Parameters<typeof fetch>[0]) => {
      urls.push(String(url));
      return response(['{"status":"success"}\n'], 200, String(url));
    }) as typeof fetch;
    let ensured = 0;
    await expect(
      new ModelAcquisition({
        transport,
        verify: async () => verified,
        origin: async () => {
          ensured++;
          return 'http://127.0.0.1:50001';
        },
      }).downloadAndUse(id, () => {}),
    ).resolves.toEqual(verified);
    expect(ensured).toBe(1);
    expect(urls).toEqual(['http://127.0.0.1:50001/api/pull']);
  });
  it('a runtime that could not start fails Download and use as runtime-start-failed, downloading nothing', async () => {
    let called = 0;
    const transport = (async () => {
      called++;
      throw Error('must not download');
    }) as typeof fetch;
    const failure = new ModelAcquisition({
      transport,
      verify: async () => verified,
      origin: async () => {
        throw new Error('runtime-start-failed');
      },
    }).downloadAndUse(id, () => {});
    await expect(failure).rejects.toBeInstanceOf(EmbeddingUnavailable);
    await expect(failure).rejects.toThrow('runtime-start-failed');
    expect(called).toBe(0);
  });
});
