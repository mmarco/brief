import { EMBEDDING_MODELS, type EmbeddingModelId } from '../shared/web/embeddingModels';
import type { VerifiedEmbeddingModel } from './localEmbedding';
import { EmbeddingUnavailable } from './localEmbedding';
import { isLoopbackOllamaOrigin, ollamaOrigin } from './localOllama';

export interface PullProgress {
  readonly status: string;
  readonly completed: number;
  readonly total: number;
}
export type VerifyInstalled = (id: EmbeddingModelId, signal?: AbortSignal) => Promise<VerifiedEmbeddingModel>;
export interface ModelAcquisitionOptions {
  readonly transport?: typeof fetch;
  readonly verify: VerifyInstalled;
  readonly timeoutMs?: number;
  /** Resolves the runtime to pull into: main's embedding runtime ensure() (D4); this process's origin by default. */
  readonly origin?: () => Promise<string | null>;
}
export type PullFailure =
  | 'model-download-timeout'
  | 'model-download-redirect'
  | 'model-download-disk-full'
  | 'model-download-permission-denied'
  | 'model-download-invalid-progress'
  | 'model-download-failed'
  | 'model-download-progress-too-large'
  | 'model-download-incomplete'
  | 'model-download-unavailable'
  | `model-download-http-${number}`;
export interface PullOptions {
  readonly transport: typeof fetch;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  /** The loopback runtime to pull into; ollamaOrigin() when omitted. */
  readonly origin?: string | null | undefined;
  readonly fail: (code: PullFailure) => Error;
}
/**
 * Streams one loopback `/api/pull`. The one owner of model downloads: callers
 * reach it only from an explicit user action (embedding Settings, question
 * filter Settings), never at boot or from a query.
 */
export async function pullOllamaModel(
  tag: string,
  onProgress: (value: PullProgress) => void,
  options: PullOptions,
): Promise<void> {
  const { signal, fail } = options;
  signal?.throwIfAborted();
  const origin = options.origin === undefined ? ollamaOrigin() : options.origin;
  if (origin === null || !isLoopbackOllamaOrigin(origin)) throw fail('model-download-unavailable');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(fail('model-download-timeout')), options.timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const own = new Set<Error>();
  const raise = (code: PullFailure): never => {
    const e = fail(code);
    own.add(e);
    throw e;
  };
  try {
    const response = await options.transport(`${origin}/api/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: tag, stream: true, insecure: false }),
      signal: controller.signal,
      redirect: 'error',
      credentials: 'omit',
    });
    if (response.redirected || new URL(response.url).origin !== origin) raise('model-download-redirect');
    if (!response.ok || !response.body)
      raise(
        response.status === 507
          ? 'model-download-disk-full'
          : response.status === 403
            ? 'model-download-permission-denied'
            : `model-download-http-${response.status}`,
      );
    reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '',
      success = false;
    const parse = (line: string): void => {
      if (!line.trim()) return;
      let item: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(line) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error();
        item = parsed as Record<string, unknown>;
      } catch {
        raise('model-download-invalid-progress');
      }
      if (typeof item.error === 'string')
        raise(
          /no space|disk full|insufficient storage/i.test(item.error)
            ? 'model-download-disk-full'
            : /permission|access denied/i.test(item.error)
              ? 'model-download-permission-denied'
              : 'model-download-failed',
        );
      if (item.status === 'success') {
        success = true;
        return;
      }
      if (success) raise('model-download-invalid-progress');
      if (typeof item.status !== 'string') raise('model-download-invalid-progress');
      const completed =
        typeof item.completed === 'number' && Number.isFinite(item.completed) && item.completed >= 0
          ? item.completed
          : 0;
      const total = typeof item.total === 'number' && Number.isFinite(item.total) && item.total >= 0 ? item.total : 0;
      onProgress({ status: item.status as string, completed, total });
    };
    while (true) {
      signal?.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      buffer += decoder.decode(next.value, { stream: true });
      if (buffer.length > 1_000_000) raise('model-download-progress-too-large');
      let index = buffer.indexOf('\n');
      while (index >= 0) {
        parse(buffer.slice(0, index));
        buffer = buffer.slice(index + 1);
        index = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) parse(buffer);
    if (!success) raise('model-download-incomplete');
  } catch (error) {
    if (signal?.aborted) throw signal.reason;
    if (controller.signal.aborted) throw fail('model-download-timeout');
    throw error instanceof Error && own.has(error) ? error : fail('model-download-unavailable');
  } finally {
    await reader?.cancel().catch(() => {});
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
/** Downloads only an allowlisted model after an explicit user action. */
export class ModelAcquisition {
  private readonly transport: typeof fetch;
  private readonly timeoutMs: number;
  constructor(private readonly options: ModelAcquisitionOptions) {
    this.transport = options.transport ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30 * 60_000;
  }
  async useInstalled(id: EmbeddingModelId, signal?: AbortSignal): Promise<VerifiedEmbeddingModel> {
    return this.options.verify(id, signal);
  }
  async downloadAndUse(
    id: EmbeddingModelId,
    onProgress: (value: PullProgress) => void,
    signal?: AbortSignal,
  ): Promise<VerifiedEmbeddingModel> {
    // The runtime starts on this explicit action when the user's own Ollama is absent (D4).
    let origin: string | null;
    try {
      origin = await (this.options.origin ?? (async () => ollamaOrigin()))();
    } catch (error) {
      throw new EmbeddingUnavailable(
        error instanceof Error && error.message === 'runtime-start-failed'
          ? 'runtime-start-failed'
          : 'model-download-unavailable',
      );
    }
    signal?.throwIfAborted();
    await pullOllamaModel(EMBEDDING_MODELS[id].tag, onProgress, {
      transport: this.transport,
      timeoutMs: this.timeoutMs,
      signal,
      origin,
      fail: (code) => new EmbeddingUnavailable(code),
    });
    signal?.throwIfAborted();
    return await this.options.verify(id, signal);
  }
}
