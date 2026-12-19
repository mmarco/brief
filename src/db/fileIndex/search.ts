import type { Db } from '../index';
import type { RagScope } from '../../shared/web/ragSearch';
import type { FileMatch } from '../../shared/web/fileIndex';
import type { ChunkEmbedder } from '../rag/embed';
import { vecBlob } from '../rag/schema';
import { ragModelState, semanticServable } from '../rag/model';
import { normalizeQuery, parseQuery, phraseAnyExpr } from '../rag/query';
import { eligibleFiles } from './read';
import { allowedByAttention, fileAttentionParams } from './attention';

// Cross-modal Nomic scores are lower than text-to-text scores. The pinned Windows
// pair produced ~0.065 for known screenshots and ~0.035 for unrelated controls.
const MIN_VISUAL_COSINE = 0.055;

export async function embedFileChunks(db: Db, embedding: ChunkEmbedder, signal: AbortSignal) {
  const state = ragModelState(db);
  if (!semanticServable(state)) return;
  if (
    !db.prepare('SELECT 1 FROM file_index_chunks WHERE vector IS NULL OR digest<>? LIMIT 1').get(state.artifact_digest)
  )
    return;
  const chunks = db
    .prepare(
      `SELECT c.id,c.text FROM file_index_chunks c JOIN file_index_pages p ON p.id=c.page_id
    JOIN file_index_files f ON f.id=p.file_id WHERE (c.vector IS NULL OR c.digest<>?) AND ${allowedByAttention(db)} LIMIT 8`,
    )
    .all(fileAttentionParams(db), state.artifact_digest) as { id: number; text: string }[];
  if (!chunks.length) return;
  const vectors = await embedding.embed(
    state.active_model,
    chunks.map((c) => c.text),
    'document',
    signal,
    { truncate: true },
  );
  if (signal.aborted) return;
  db.transaction(() => {
    const cur = ragModelState(db);
    if (!semanticServable(cur) || cur.generation !== state.generation) return;
    const write = db.prepare(`UPDATE file_index_chunks SET vector=?,digest=? WHERE id=? AND EXISTS(
    SELECT 1 FROM file_index_pages p JOIN file_index_files f ON f.id=p.file_id WHERE p.id=file_index_chunks.page_id AND ${allowedByAttention(db)})`);
    const attention = fileAttentionParams(db);
    chunks.forEach((c, i) => {
      const v = vectors[i];
      if (v?.length === 768 && v.every(Number.isFinite)) write.run(attention, vecBlob(v), state.artifact_digest, c.id);
    });
  })();
}
interface Candidate extends FileMatch {
  pid: number;
}
export function searchFiles(
  db: Db,
  query: string,
  k: number,
  vector: Float32Array | null,
  scope?: RagScope,
): FileMatch[] {
  const match = normalizeQuery(query);
  if (!match || !db.prepare('SELECT 1 FROM file_index_pages LIMIT 1').get()) return [];
  const { sql, params } = eligibleFiles(db, scope);
  const required = phraseAnyExpr(parseQuery(query).phrases);
  const base = `WITH eligible AS (${sql}), pages AS (SELECT p.id pid,f.id,f.revision,f.account_id accountId,f.record_id recordId,f.title,f.source,f.page_count pageCount,p.page
 FROM eligible f JOIN file_index_pages p ON p.file_id=f.id
 ${required ? 'WHERE p.id IN (SELECT c.page_id FROM file_index_fts JOIN file_index_chunks c ON c.id=file_index_fts.rowid WHERE file_index_fts MATCH ?)' : ''}) `;
  const values = required ? [...params, required] : params;
  const limit = Math.max(30, k * 3);
  const legs: Candidate[][] = [
    db
      .prepare(
        base +
          `SELECT p.*,substr(c.text,1,300) snippet FROM file_index_fts JOIN file_index_chunks c ON c.id=file_index_fts.rowid JOIN pages p ON p.pid=c.page_id WHERE file_index_fts MATCH ? ORDER BY rank,c.id LIMIT ?`,
      )
      .all(...values, match, limit) as Candidate[],
  ];
  if (vector) {
    const v = vecBlob(vector);
    const digest = ragModelState(db).artifact_digest;
    legs.push(
      db
        .prepare(
          base +
            `SELECT p.*,substr(c.text,1,300) snippet FROM pages p JOIN file_index_chunks c ON c.page_id=p.pid WHERE c.vector IS NOT NULL AND c.digest=? AND vec_distance_cosine(c.vector,?)<0.65 ORDER BY vec_distance_cosine(c.vector,?),c.id LIMIT ?`,
        )
        .all(...values, digest, v, v, limit) as Candidate[],
    );
    legs.push(
      db
        .prepare(
          base +
            `SELECT p.*,substr(a.description,1,300) snippet FROM pages p JOIN file_index_pages a ON a.id=p.pid WHERE a.vision IS NOT NULL AND a.vision_recipe=(SELECT recipe FROM file_index_config) AND vec_distance_cosine(a.vision,?)<? ORDER BY vec_distance_cosine(a.vision,?),a.id LIMIT ?`,
        )
        .all(...values, v, 1 - MIN_VISUAL_COSINE, v, limit) as Candidate[],
    );
  }
  const scores = new Map<number, { score: number; row: FileMatch }>();
  legs.forEach((rows, leg) => {
    const seen = new Set<number>();
    for (const { pid, ...row } of rows) {
      if (seen.has(pid)) continue;
      seen.add(pid);
      const hit = scores.get(pid) ?? {
        score: 0,
        row: { ...row, matchedBy: leg === 2 ? 'visual' : 'text', pages: [row.page] },
      };
      if (leg === 2 && hit.row.matchedBy === 'text') hit.row.matchedBy = 'both';
      hit.score += (leg === 0 && (required || /\d/.test(query)) ? 3 : 1) / (60 + seen.size);
      scores.set(pid, hit);
    }
  });
  const grouped = new Map<string, FileMatch>();
  for (const { row } of [...scores.values()].sort(
    (a, b) => b.score - a.score || a.row.id.localeCompare(b.row.id) || a.row.page - b.row.page,
  )) {
    const old = grouped.get(row.id);
    if (old) old.pages.push(row.page);
    else if (grouped.size < k) grouped.set(row.id, row);
  }
  return [...grouped.values()];
}
