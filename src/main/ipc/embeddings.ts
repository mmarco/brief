/** The local embedding model's requests (Settings): the one model, download, cancel and disable. */
import type { EmbeddingSnapshot } from '../../shared/web/embeddingModels.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type EmbeddingsRequest = keyof ReturnType<typeof createEmbeddingsIpc>;

export interface EmbeddingController {
  snapshot(): EmbeddingSnapshot;
  useInstalled(): Promise<EmbeddingSnapshot> | EmbeddingSnapshot;
  downloadAndUse(): Promise<EmbeddingSnapshot> | EmbeddingSnapshot;
  cancel(): Promise<EmbeddingSnapshot> | EmbeddingSnapshot;
  disable(): Promise<EmbeddingSnapshot> | EmbeddingSnapshot;
}

export function createEmbeddingsIpc(controller: () => EmbeddingController) {
  return {
    getSourceEmbeddings: () => controller().snapshot(),
    useInstalledSourceEmbedding: () => controller().useInstalled(),
    downloadSourceEmbedding: () => controller().downloadAndUse(),
    cancelSourceEmbedding: () => controller().cancel(),
    disableSourceEmbedding: () => controller().disable(),
  } satisfies DomainHandlers;
}
