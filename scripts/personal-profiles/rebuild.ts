/**
 * The rebuild step of the personal test profiles (add-personal-test-profiles design D8). It builds the search index of
 * an anonymized fixture again, in this process, with the owners that the retrieval worker runs
 * (src/main/workers/retrieval-worker.ts): `rebuildRagIndex` (the worker's `rebuild` message), then `stepRagIndex` until
 * no record is left (the worker's tick), then, with an embedding runtime, `reconcileVectors` and `stepEmbed`.
 *
 * The database is opened with the app's own `open`, so a fixture of an older schema gets this build's migrations, and a
 * newer one is refused. The step calls no network service and downloads no model: without an embedder (the default),
 * or without sqlite-vec, or with the model disabled in the source, it builds the full-text index only and reports
 * `vectors: false`.
 *
 * The file index of images and PDF pages (migration 129) needs the app's PDF reader, OCR and vision model
 * (src/main/fileIndex/runtime.ts). The step does not build it: the fixture's file index stays empty, and the report says
 * `fileIndex: false` with `fileIndexReason: 'no-file-index-runtime'`. The app builds it from the fixture's generated
 * files when it runs.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { open, schemaVersionOf } from '../../src/db/index';
import { RAG_TARGET, ragIndexing, rebuildRagIndex, stepRagIndex } from '../../src/db/rag/indexer';
import { reconcileVectors, stepEmbed, type ChunkEmbedder } from '../../src/db/rag/embed';
import { hasUnembeddedRagChunks, ragModelState, semanticServable } from '../../src/db/rag/model';
import { initializeVecTables } from '../../src/db/rag/schema';
import { loadSqliteVec } from '../../src/main/sqliteVecExtension';
import { DATABASE_FILE } from './copy';

/** The longest time that indexing can take before the step stops. */
export const DEFAULT_REBUILD_TIMEOUT_MS = 6 * 60 * 60 * 1000;

export interface RebuildOptions {
  /** The embedding runtime. Absent or null: the full-text index only. */
  embedder?: ChunkEmbedder | null;
  say?: (line: string) => void;
  timeoutMs?: number;
}

export interface RebuildReport {
  schemaVersion: number | null;
  documents: number;
  chunks: number;
  /** Records whose search document failed: the app could not read them (a defect of the anonymization). */
  failed: number;
  vectors: boolean;
  /** Why vectors are absent, when they are. */
  vectorsReason?: 'sqlite-vec-unavailable' | 'no-embedding-runtime' | 'model-disabled' | 'embedding-incomplete';
  /** The file index of images and PDF pages. The step never builds it. */
  fileIndex: false;
  fileIndexReason: 'no-file-index-runtime';
}

export class RebuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RebuildError';
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Builds the search index of the fixture in `profileDir` again. Only for a fixture: never for a source profile. */
export async function rebuildSearchIndex(profileDir: string, options: RebuildOptions = {}): Promise<RebuildReport> {
  const say = options.say ?? (() => {});
  const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_REBUILD_TIMEOUT_MS);
  const db = open(join(profileDir, DATABASE_FILE));
  try {
    let vec = false;
    try {
      loadSqliteVec(db);
      initializeVecTables(db);
      vec = true;
    } catch {
      /* Lexical search stays available without the extension, as in the worker. */
    }
    // The fixture emptied the per-account progress of the index (a derived table). Migration 030 fills it from the
    // connections, and a new connection fills it by trigger; the fixture's connections exist already.
    db.prepare(
      'INSERT OR IGNORE INTO rag_account_state(account_id,generation) SELECT account_id,generation FROM source_connections',
    ).run();
    rebuildRagIndex(db);
    const progress = db.prepare(
      "SELECT (SELECT count(*) FROM source_projection_work WHERE state='pending') AS work, (SELECT count(*) FROM rag_documents) AS docs, (SELECT group_concat(after_id || enumerated) FROM rag_account_state) AS accounts",
    );
    let steps = 0;
    while (ragIndexing(db)) {
      const before = JSON.stringify(progress.get());
      await stepRagIndex(db);
      steps++;
      if (steps % 50 === 0) say(`Rebuild: ${(progress.get() as { docs: number }).docs} documents so far.`);
      if (Date.now() > deadline) throw new RebuildError('The search index did not finish before the time limit.');
      // Work that failed waits for its retry time; the loop waits too, instead of spinning.
      if (JSON.stringify(progress.get()) === before) await sleep(50);
    }

    let vectorsReason: RebuildReport['vectorsReason'];
    const state = ragModelState(db);
    if (!vec) vectorsReason = 'sqlite-vec-unavailable';
    else if (!options.embedder) vectorsReason = 'no-embedding-runtime';
    else if (state.enabled !== 1) vectorsReason = 'model-disabled';
    else {
      reconcileVectors(db);
      while ((await stepEmbed(db, options.embedder)) > 0)
        if (Date.now() > deadline) throw new RebuildError('The vectors did not finish before the time limit.');
      if (!semanticServable(ragModelState(db)) || hasUnembeddedRagChunks(db)) vectorsReason = 'embedding-incomplete';
    }
    const counts = db
      .prepare(
        `SELECT (SELECT count(*) FROM rag_documents) AS documents, (SELECT count(*) FROM rag_chunks) AS chunks,
          (SELECT count(*) FROM source_projection_work WHERE target_id=? AND state='error') AS failed`,
      )
      .get(RAG_TARGET) as { documents: number; chunks: number; failed: number };
    // The index work deletes and rewrites rows: VACUUM leaves no free page and no bytes of a deleted row, so the leak
    // check of the fixture finds only live values and the bytes that the anonymize step would have left.
    db.exec('VACUUM');
    db.pragma('wal_checkpoint(TRUNCATE)');
    // The fixture is a file at rest: in rollback mode, a read-only open (the leak check, the manifest) makes no `-wal`
    // and `-shm` files. A run clone opens through `open`, which sets the app's write-ahead log again.
    db.pragma('journal_mode = DELETE');
    say(
      `Rebuild: ${counts.documents} documents, ${counts.chunks} chunks, vectors ${vectorsReason ? `absent (${vectorsReason})` : 'built'}, file index absent (no-file-index-runtime).`,
    );
    if (counts.failed > 0)
      say(`Rebuild: the app could not read ${counts.failed} fixture records; they have no search document.`);
    return {
      schemaVersion: schemaVersionOf(db),
      ...counts,
      vectors: vectorsReason === undefined,
      ...(vectorsReason ? { vectorsReason } : {}),
      fileIndex: false,
      fileIndexReason: 'no-file-index-runtime',
    };
  } finally {
    db.close();
    for (const suffix of ['-wal', '-shm']) rmSync(join(profileDir, `${DATABASE_FILE}${suffix}`), { force: true });
  }
}
