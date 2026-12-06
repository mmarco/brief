/**
 * Which embedding model the engine uses (`rag_model_state`, the renamed
 * `semantic_state` of migration 022). Main activates a model only after its
 * identity is verified; the retrieval worker owns the vectors.
 */
import type { Db } from '../index';
export function hasUnembeddedRagChunks(db: Db): boolean {
  return !!db.prepare('SELECT 1 FROM rag_chunks WHERE embedded=0 LIMIT 1').get();
}
import { EMBEDDING_MODELS, type EmbeddingModelId } from '../../shared/web/embeddingModels';

export interface RagModelState {
  active_model: EmbeddingModelId | null;
  artifact_digest: string | null;
  generation: number;
  enabled: 0 | 1;
  /** The artifact the stored vectors were computed with. */
  vector_digest: string | null;
}

export function ragModelState(db: Db): RagModelState {
  return db
    .prepare(
      'SELECT active_model,artifact_digest,generation,enabled,vector_digest FROM rag_model_state WHERE singleton=1',
    )
    .get() as RagModelState;
}

/**
 * Enable a verified model, or disable with null. Disabling keeps the stored
 * vectors, so enabling the same artifact again serves them at once; a
 * different artifact makes the worker discard them (reconcileVectors).
 */
export function activateRagModel(db: Db, id: EmbeddingModelId | null): void {
  db.transaction(() => {
    const prior = ragModelState(db);
    if (id === null) {
      if (prior.enabled === 0) return;
      db.prepare(
        'UPDATE rag_model_state SET active_model=NULL,artifact_digest=NULL,enabled=0,generation=generation+1 WHERE singleton=1',
      ).run();
      return;
    }
    const digest = EMBEDDING_MODELS[id].manifestSha256;
    if (prior.enabled === 1 && prior.active_model === id && prior.artifact_digest === digest) return;
    db.prepare(
      'UPDATE rag_model_state SET active_model=?,artifact_digest=?,enabled=1,generation=generation+1 WHERE singleton=1',
    ).run(id, digest);
  }).immediate();
}

/** The semantic leg may serve: a model is enabled and the vectors are its own. */
export function semanticServable(
  state: RagModelState,
): state is RagModelState & { active_model: EmbeddingModelId; artifact_digest: string } {
  return (
    state.enabled === 1 &&
    state.active_model !== null &&
    state.artifact_digest !== null &&
    state.vector_digest === state.artifact_digest
  );
}
