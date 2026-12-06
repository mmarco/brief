/**
 * vec0 DDL. The vec0 module exists only on a connection that loaded
 * sqlite-vec, which is the retrieval worker's, so these statements run there
 * after `loadSqliteVec` succeeds, never in a migration (see migration 030).
 */
import type { Db } from '../index';

/** Nomic Embed Text v1.5. upstream: config.py:33 (SQLITE_RAG_EMBED_DIM default 768) */
export const VEC_DIMENSIONS = 768;

export function initializeVecTables(db: Db): void {
  // The caches of the replaced semantic engine (migrations 022 and 029).
  db.exec('DROP TABLE IF EXISTS semantic_vec_768');
  db.exec('DROP TABLE IF EXISTS semantic_vec_4096');
  // upstream: db.py vec_chunks. rowid = rag_chunks.id.
  db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS rag_vec USING vec0(embedding float[${VEC_DIMENSIONS}])`);
}

/** vec0 rowids must be bound as BigInt. */
export const vecRowid = (chunkId: number): bigint => BigInt(chunkId);

/** A vector as the little-endian float32 blob vec0 reads. */
export function vecBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}
