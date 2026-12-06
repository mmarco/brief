/**
 * The allowlisted local search embedding recipe. Artifact verified 2026-09-20.
 * Nomic (768) only since basic-rag-search: Qwen3-Embedding 8B is retired.
 */
export const EMBEDDING_MODEL_IDS = ['nomic-embed-text-v1.5'] as const;
/** The retired model id a pre-030 profile may still name (prefs, rag_model_state). */
export const RETIRED_EMBEDDING_MODEL_IDS: readonly string[] = ['qwen3-embedding-8b'];
export type EmbeddingModelId = (typeof EMBEDDING_MODEL_IDS)[number];
export interface EmbeddingSnapshot {
  readonly selected: EmbeddingModelId;
  readonly active: EmbeddingModelId | null;
  readonly pending: EmbeddingModelId | null;
  readonly enabled: boolean;
  readonly sequence: number;
  readonly phase: 'off' | 'ready' | 'downloading' | 'verifying' | 'indexing' | 'unavailable' | 'interrupted';
  readonly progress: { readonly completed: number; readonly total: number; readonly status: string } | null;
  readonly error: string | null;
}
export const DEFAULT_EMBEDDING_MODEL: EmbeddingModelId = 'nomic-embed-text-v1.5';
export interface EmbeddingModelRecipe {
  readonly id: EmbeddingModelId;
  readonly tag: string;
  readonly dimensions: number;
  readonly approximateDownloadBytes: number;
  readonly recipeVersion: string;
  readonly manifestSha256: string;
  readonly modelLayerSha256: string;
  readonly configLayerSha256: string;
  readonly architecture: string;
  readonly quantization: string;
  readonly template: string;
  readonly verifiedOllamaVersion: string;
}
export const EMBEDDING_MODELS: Readonly<Record<EmbeddingModelId, EmbeddingModelRecipe>> = {
  'nomic-embed-text-v1.5': {
    id: 'nomic-embed-text-v1.5',
    tag: 'nomic-embed-text:v1.5',
    dimensions: 768,
    approximateDownloadBytes: 274_290_656,
    recipeVersion: 'nomic-embed-text-v1.5-full-v1',
    manifestSha256: '0a109f422b47e3a30ba2b10eca18548e944e8a23073ee3f3e947efcf3c45e59f',
    modelLayerSha256: '970aa74c0a90ef7482477cf803618e776e173c007bf957f635f1015bfcfef0e6',
    configLayerSha256: '31df23ea7daa448f9ccdbbcecce6c14689c8552222b80defd3830707c0139d4f',
    architecture: 'nomic-bert',
    quantization: 'F16',
    template: '{{ .Prompt }}',
    verifiedOllamaVersion: '0.23.2',
  },
};
export function isEmbeddingModelId(value: unknown): value is EmbeddingModelId {
  return typeof value === 'string' && EMBEDDING_MODEL_IDS.some((id) => id === value);
}
/** Nomic's retrieval task prefixes (its model card requires them; UPSTREAM.md difference 5). */
export function embeddingInput(_model: EmbeddingModelId, kind: 'document' | 'query', text: string): string {
  return `${kind === 'query' ? 'search_query: ' : 'search_document: '}${text}`;
}
