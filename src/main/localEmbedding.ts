import { EMBEDDING_MODELS, embeddingInput, type EmbeddingModelId } from '../shared/web/embeddingModels';
import { localOllamaRequest, ollamaOrigin, type OllamaTransport } from './localOllama';

export class EmbeddingUnavailable extends Error {}
export class EmbeddingOversizedInput extends Error {}
export type EmbeddingTransport = OllamaTransport;
export interface VerifiedEmbeddingModel {
  readonly id: EmbeddingModelId;
  readonly digest: string;
  readonly dimensions: number;
  readonly contextLength: number;
  readonly runtimeVersion: string;
}
export interface LocalEmbeddingOptions {
  readonly transport?: EmbeddingTransport;
  readonly deadlineMs?: number;
  /**
   * Resolves the runtime to call on each need: main passes its embedding runtime's ensure(), which starts Brief's own
   * runtime when the user's is absent (self-contained-mac-install D4). By default, this process's current origin
   * (the retrieval worker's, which main keeps current); none means unavailable.
   */
  readonly origin?: () => Promise<string | null>;
}
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new EmbeddingUnavailable('invalid-model-response');
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  return typeof value === 'string' ? value : '';
}
export function versionAtLeast(observed: string, minimum: string): boolean {
  const a = observed.split('.').map(Number),
    b = minimum.split('.').map(Number);
  if (a.length !== 3 || b.length !== 3 || !a.every(Number.isInteger) || !b.every(Number.isInteger)) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i]! > b[i]!;
  }
  return true;
}
export class LocalEmbedding {
  private readonly fetcher: EmbeddingTransport;
  private readonly deadlineMs: number;
  private readonly origin: () => Promise<string | null>;
  constructor(options: LocalEmbeddingOptions = {}) {
    this.fetcher = options.transport ?? fetch;
    this.deadlineMs = options.deadlineMs ?? 60_000;
    this.origin = options.origin ?? (async () => ollamaOrigin());
  }
  /** The runtime for this need; a runtime that could not start keeps its code for Settings' unavailable state. */
  private async resolveOrigin(signal?: AbortSignal): Promise<string | null> {
    signal?.throwIfAborted();
    try {
      return await this.origin();
    } catch (error) {
      throw new EmbeddingUnavailable(
        error instanceof Error && error.message === 'runtime-start-failed'
          ? 'runtime-start-failed'
          : 'local-model-unavailable',
      );
    }
  }
  private async request(
    origin: string | null,
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<{ status: number; ok: boolean; payload: Record<string, unknown> }> {
    return localOllamaRequest(path, init, {
      transport: this.fetcher,
      deadlineMs: this.deadlineMs,
      signal,
      origin,
      fail: (code) => new EmbeddingUnavailable(code),
    });
  }
  async verify(id: EmbeddingModelId, signal?: AbortSignal): Promise<VerifiedEmbeddingModel> {
    const recipe = EMBEDDING_MODELS[id];
    const origin = await this.resolveOrigin(signal);
    const [versionResponse, tagsResponse, showResponse] = await Promise.all([
      this.request(origin, '/api/version', { method: 'GET' }, signal),
      this.request(origin, '/api/tags', { method: 'GET' }, signal),
      this.request(
        origin,
        '/api/show',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: recipe.tag }),
        },
        signal,
      ),
    ]);
    if (!versionResponse.ok || !tagsResponse.ok || !showResponse.ok)
      throw new EmbeddingUnavailable('local-model-unavailable');
    const version = string(versionResponse.payload.version);
    if (!versionAtLeast(version, recipe.verifiedOllamaVersion)) throw new EmbeddingUnavailable('local-runtime-too-old');
    const models = tagsResponse.payload.models;
    if (!Array.isArray(models)) throw new EmbeddingUnavailable('invalid-model-list');
    const listing = models.map(object).find((row) => row.name === recipe.tag);
    if (!listing) throw new EmbeddingUnavailable('local-model-missing');
    const digest = string(listing.digest);
    if (digest !== recipe.manifestSha256) throw new EmbeddingUnavailable('local-model-identity-changed');
    const shown = showResponse.payload;
    const details = object(shown.details),
      info = object(shown.model_info);
    const dimension = info[`${recipe.architecture}.embedding_length`],
      context = info[`${recipe.architecture}.context_length`];
    if (
      details.family !== recipe.architecture ||
      details.quantization_level !== recipe.quantization ||
      shown.template !== recipe.template ||
      info['general.architecture'] !== recipe.architecture ||
      dimension !== recipe.dimensions ||
      typeof context !== 'number' ||
      context < 1
    )
      throw new EmbeddingUnavailable('local-model-incompatible');
    return { id, digest, dimensions: recipe.dimensions, contextLength: context, runtimeVersion: version };
  }
  /** `truncate`: let Ollama cut an input at the model's context, as sqlite-rag-mcp does (its ollama client default); otherwise an oversize input throws. */
  async embed(
    id: EmbeddingModelId,
    inputs: readonly string[],
    kind: 'document' | 'query',
    signal?: AbortSignal,
    options: { truncate?: boolean } = {},
  ): Promise<readonly Float32Array[]> {
    if (inputs.length === 0) return [];
    const recipe = EMBEDDING_MODELS[id],
      batchSize = 8;
    const before = await this.verify(id, signal),
      origin = await this.resolveOrigin(signal),
      vectors: Float32Array[] = [];
    for (let offset = 0; offset < inputs.length; offset += batchSize) {
      signal?.throwIfAborted();
      const batch = inputs.slice(offset, offset + batchSize);
      const response = await this.request(
        origin,
        '/api/embed',
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: recipe.tag,
            input: batch.map((input) => embeddingInput(id, kind, input)),
            truncate: options.truncate === true,
          }),
        },
        signal,
      );
      if (!response.ok) {
        const payload = response.payload;
        if (response.status === 400 && /context length|too long|exceeds/i.test(string(payload.error)))
          throw new EmbeddingOversizedInput('local-model-input-too-long');
        throw new EmbeddingUnavailable(`local-model-http-${response.status}`);
      }
      const payload = response.payload;
      if (!Array.isArray(payload.embeddings) || payload.embeddings.length !== batch.length)
        throw new EmbeddingUnavailable('local-model-cardinality');
      for (const raw of payload.embeddings) {
        if (
          !Array.isArray(raw) ||
          raw.length !== recipe.dimensions ||
          !raw.every((value) => typeof value === 'number' && Number.isFinite(value))
        )
          throw new EmbeddingUnavailable('local-model-invalid-vector');
        const vector = Float32Array.from(raw as number[]);
        let squared = 0;
        for (const value of vector) squared += value * value;
        if (!Number.isFinite(squared) || squared <= 0) throw new EmbeddingUnavailable('local-model-zero-vector');
        const norm = Math.sqrt(squared);
        for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / norm;
        vectors.push(vector);
      }
    }
    const after = await this.verify(id, signal);
    if (before.digest !== after.digest || before.runtimeVersion !== after.runtimeVersion)
      throw new EmbeddingUnavailable('local-model-identity-changed');
    return vectors;
  }
}
