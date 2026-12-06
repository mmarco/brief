/**
 * Chunk embeddings (upstream: indexer.py `_embed_chunks`, UPSTREAM.md
 * difference 6). Retrieval worker only: every statement here touches vec0.
 */
import type { Db } from '../index';
import type { EmbeddingModelId } from '../../shared/web/embeddingModels';
import type { RagAccountStatus } from '../../shared/web/ragSearch';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { ragModelState } from './model';
import { VEC_DIMENSIONS, vecBlob, vecRowid } from './schema';

// upstream: indexer.py:21 (_EMBED_BATCH_SIZE)
export const EMBED_BATCH_SIZE = 16;

export interface ChunkEmbedder {
  embed(
    id: EmbeddingModelId,
    inputs: readonly string[],
    kind: 'document' | 'query',
    signal?: AbortSignal,
    options?: { truncate?: boolean },
  ): Promise<readonly Float32Array[]>;
}

/**
 * Keeps rag_vec in the active model's space: a different artifact discards
 * the stored vectors before any new one is written; a disabled model keeps
 * them for a later re-enable.
 */
export function reconcileVectors(db: Db): void {
  db.transaction(() => {
    const state = ragModelState(db);
    if (state.enabled !== 1 || !state.artifact_digest || state.vector_digest === state.artifact_digest) return;
    db.prepare('DELETE FROM rag_vec').run();
    db.prepare('DELETE FROM rag_vec_cleanup').run();
    db.prepare('UPDATE rag_chunks SET embedded=0 WHERE embedded=1').run();
    db.prepare('UPDATE rag_model_state SET vector_digest=? WHERE singleton=1').run(state.artifact_digest);
  }).immediate();
}

/** Removes vectors of deleted chunks (a cascade cannot reach the virtual table). */
export function drainVecCleanup(db: Db, limit = 500): number {
  return db
    .transaction(() => {
      const rows = db.prepare('SELECT chunk_id FROM rag_vec_cleanup ORDER BY chunk_id LIMIT ?').all(limit) as {
        chunk_id: number;
      }[];
      const remove = db.prepare('DELETE FROM rag_vec WHERE rowid=?'),
        done = db.prepare('DELETE FROM rag_vec_cleanup WHERE chunk_id=?');
      for (const { chunk_id } of rows) {
        remove.run(vecRowid(chunk_id));
        done.run(chunk_id);
      }
      return rows.length;
    })
    .immediate();
}

const PENDING = `SELECT c.id,c.text FROM rag_chunks c JOIN rag_documents d ON d.record_id=c.record_id
  JOIN source_records r ON r.id=d.record_id JOIN source_connections sc ON sc.account_id=r.account_id
  WHERE c.embedded=0 AND ${sourceEligibleSql('r', 'sc', 'retrieval')} AND d.revision=r.revision ORDER BY c.id LIMIT ?`;

/**
 * Embeds one batch of current, unembedded chunks. The model call holds no
 * transaction; the write re-checks that each chunk still has the same text and
 * the model generation is unchanged, so a chunk replaced or a model disabled
 * mid-batch stores nothing. Returns the number of vectors stored.
 */
export async function stepEmbed(
  db: Db,
  embedding: ChunkEmbedder,
  signal?: AbortSignal,
  batch = EMBED_BATCH_SIZE,
): Promise<number> {
  const state = ragModelState(db);
  if (state.enabled !== 1 || !state.active_model || state.vector_digest !== state.artifact_digest) return 0;
  const rows = db.prepare(PENDING).all(batch) as { id: number; text: string }[];
  if (!rows.length) return 0;
  const vectors = await embedding.embed(
    state.active_model,
    rows.map((r) => r.text),
    'document',
    signal,
    { truncate: true },
  );
  if (signal?.aborted) return 0;
  if (vectors.length !== rows.length || vectors.some((v) => v.length !== VEC_DIMENSIONS))
    throw new Error('rag-embedding-shape');
  return db
    .transaction(() => {
      const now = ragModelState(db);
      if (now.generation !== state.generation || now.enabled !== 1 || now.vector_digest !== state.vector_digest)
        return 0;
      const same = db.prepare(`SELECT 1 FROM rag_chunks c JOIN rag_documents d ON d.record_id=c.record_id
      JOIN source_records r ON r.id=d.record_id JOIN source_connections sc ON sc.account_id=r.account_id
      WHERE c.id=? AND c.text=? AND c.embedded=0 AND d.revision=r.revision AND ${sourceEligibleSql('r', 'sc', 'retrieval')}`);
      const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)'),
        mark = db.prepare('UPDATE rag_chunks SET embedded=1 WHERE id=?');
      let stored = 0;
      rows.forEach((row, i) => {
        if (!same.get(row.id, row.text)) return;
        insert.run(vecRowid(row.id), vecBlob(vectors[i]!));
        mark.run(row.id);
        stored++;
      });
      return stored;
    })
    .immediate();
}

/** Indexed and embedded chunk counts, per account. */
export function ragCounts(db: Db): RagAccountStatus[] {
  return db
    .prepare(
      `SELECT d.account_id accountId,a.source source,count(DISTINCT d.record_id) documents,count(c.id) chunks,coalesce(sum(c.embedded),0) embedded
    FROM rag_documents d JOIN source_accounts a ON a.id=d.account_id LEFT JOIN rag_chunks c ON c.record_id=d.record_id
    JOIN source_records r ON r.id=d.record_id JOIN source_connections sc ON sc.account_id=r.account_id
    WHERE d.revision=r.revision AND ${sourceEligibleSql('r', 'sc', 'retrieval')} GROUP BY d.account_id ORDER BY a.source,d.account_id`,
    )
    .all() as RagAccountStatus[];
}
