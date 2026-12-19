import { listScopedKnowledge } from '../../db/knowledge/knowledgeReaderCatalog';
import type { SourceStatusFacts, WhatsappHistory } from '../../shared/web/sourceStatusMetadata';
import type { SourceSyncSnapshot } from '../../shared/web/sourceSyncStatus';
import { readSourceStatusFacts, readWhatsappHistory, statusAccounts } from '../../db/source/sourceStatusMetadata';
import { listSourceSyncSnapshots } from '../../db/source/sourceSyncStatus';
/**
 * The retrieval utilityProcess: the sqlite-rag-mcp port (src/db/rag/) owns
 * indexing, embedding and search here, the only connection that loads
 * sqlite-vec. Foreground queries preempt background embedding.
 */
import { open, setBusyTimeout, type Db } from '../../db/index';
import { loadSqliteVec } from '../sqliteVecExtension';
import { LocalEmbedding } from '../localEmbedding';
import { config, discoverFiles, importBounds } from '../../db/fileIndex/queue';
import { embedFileChunks } from '../../db/fileIndex/search';
import { setOllamaOrigin } from '../localOllama';
import { initializeVecTables } from '../../db/rag/schema';
import { ragIndexing, rebuildRagIndex, stepRagIndex } from '../../db/rag/indexer';
import { drainVecCleanup, ragCounts, reconcileVectors, stepEmbed, type ChunkEmbedder } from '../../db/rag/embed';
import { hasUnembeddedRagChunks, ragModelState, semanticServable } from '../../db/rag/model';
import { countBySource, runRagSearch } from '../../db/rag/search';
import {
  RAG_K_DEFAULT,
  validateRagRequest,
  type RagMode,
  type RagStatus,
  type RagWarning,
} from '../../shared/web/ragSearch';
import type { RetrievalRequest, RetrievalReply } from './retrieval-protocol';
import { describeSyncError } from '../sourceSyncErrors';

type QueryMessage = Extract<RetrievalRequest, { type: 'query' }>;
export const EMBED_RETRY_MS = 30_000;
/**
 * How long a background index or vector write waits for another writer. The wait is synchronous, so it holds this
 * worker's one thread: with the connection default (5 s, src/db/index.ts) a heavy import made the Settings status reads
 * pass their 5 s limit. A refused write stays queued, and the next tick tries it again.
 */
export const BACKGROUND_BUSY_MS = 100;
/** A user's Rebuild waits for the other writer as every foreground write does. */
const FOREGROUND_BUSY_MS = 5000;
const isBusy = (error: unknown): boolean =>
  error !== null && typeof error === 'object' && 'code' in error && String(error.code).startsWith('SQLITE_BUSY');

export function createRetrievalWorker(
  db: Db,
  send: (reply: RetrievalReply) => void,
  embeddingOverride?: ChunkEmbedder,
): { handle: (msg: RetrievalRequest) => void; stop: () => Promise<void> } {
  let vecAvailable = false;
  try {
    loadSqliteVec(db);
    initializeVecTables(db);
    vecAvailable = true;
  } catch {
    /* Lexical search remains available without the extension. */
  }
  setBusyTimeout(db, BACKGROUND_BUSY_MS);
  const embedding: ChunkEmbedder = embeddingOverride ?? new LocalEmbedding();
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let background: AbortController | null = null;
  const foreground = new Map<number, AbortController>();
  /** After a failed embedding batch (model offline), wait before calling the model again. */
  let embedRetryAt = 0;
  let nextDiscovery = 0;
  let lastConfig = '';

  /** Records still to index, or chunks still to embed with a servable model. */
  function busy(): boolean {
    if (ragIndexing(db)) return true;
    const state = ragModelState(db);
    return vecAvailable && state.enabled === 1 && hasUnembeddedRagChunks(db);
  }

  function status(): RagStatus {
    const state = ragModelState(db);
    return {
      accounts: ragCounts(db),
      indexing: busy(),
      semantic: !vecAvailable
        ? 'unavailable'
        : state.enabled !== 1
          ? 'disabled'
          : semanticServable(state)
            ? 'ready'
            : 'unavailable',
    };
  }

  /** upstream: server.py `run_search`, with the query embedded through the pinned local model. */
  async function query(msg: QueryMessage, signal: AbortSignal): Promise<void> {
    const request = msg.request;
    validateRagRequest(request);
    const k = request.k ?? RAG_K_DEFAULT,
      mode: RagMode = request.mode ?? 'hybrid';
    const reply = (vector: Float32Array | null, warning?: RagWarning) => {
      if (!signal.aborted)
        send({
          id: msg.id,
          type: 'result',
          value: runRagSearch(db, request.query, k, mode, vector, warning, busy(), request.scope),
        });
    };
    if (mode === 'lexical' || !request.query.trim()) {
      reply(null);
      return;
    }
    if (!vecAvailable) {
      reply(null, 'sqlite-vec-unavailable');
      return;
    }
    const state = ragModelState(db);
    if (state.enabled !== 1) {
      reply(null, 'model-disabled');
      return;
    }
    if (!semanticServable(state)) {
      reply(null, 'model-unavailable');
      return;
    }
    let vector: Float32Array | undefined;
    try {
      vector = (await embedding.embed(state.active_model, [request.query], 'query', signal))[0];
    } catch {
      if (!signal.aborted) reply(null, 'embedding-failed');
      return;
    }
    if (signal.aborted) return;
    // A model switched while the query was embedded answers lexically.
    const now = ragModelState(db);
    if (!vector || now.generation !== state.generation || !semanticServable(now)) {
      reply(null, 'model-unavailable');
      return;
    }
    reply(vector);
  }

  function runForeground(msg: QueryMessage): void {
    background?.abort(new Error('foreground-priority'));
    const controller = new AbortController();
    foreground.set(msg.id, controller);
    const work = query(msg, controller.signal);
    void work
      .catch((error) => {
        if (!controller.signal.aborted)
          send({
            id: msg.id,
            type: 'error',
            code: error instanceof Error && /^invalid-/.test(error.message) ? error.message : 'retrieval-unavailable',
          });
      })
      .finally(() => foreground.delete(msg.id));
  }

  const metadataWork = new Set<Promise<void>>();
  async function yieldMetadata(): Promise<void> {
    do {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    } while (foreground.size > 0 && !abort.signal.aborted);
    if (abort.signal.aborted) throw Error('retrieval-closed');
  }
  async function metadata(
    msg: Extract<RetrievalRequest, { type: 'source-facts' | 'sync-status' | 'whatsapp-history' }>,
  ): Promise<void> {
    try {
      let value: SourceStatusFacts | SourceSyncSnapshot[] | WhatsappHistory;
      if (msg.type === 'source-facts') value = await readSourceStatusFacts(db, yieldMetadata);
      else if (msg.type === 'sync-status') {
        value = [];
        const now = Date.now();
        for (const a of statusAccounts(db)) {
          await yieldMetadata();
          value.push(...listSourceSyncSnapshots(db, now, a.id));
        }
      } else {
        value = {};
        for (const a of statusAccounts(db).filter((a) => a.source === 'whatsapp')) {
          await yieldMetadata();
          Object.assign(value, readWhatsappHistory(db, a.id));
        }
      }
      if (!abort.signal.aborted) send({ id: msg.id, type: 'result', value });
    } catch {
      if (!abort.signal.aborted) send({ id: msg.id, type: 'error', code: 'source-status-unavailable' });
    }
  }
  function respond(msg: RetrievalRequest): void {
    if (msg.type === 'cancel') {
      foreground.get(msg.requestId)?.abort();
      return;
    }
    if (msg.type === 'embedding-origin') {
      try {
        setOllamaOrigin(msg.origin);
      } catch {
        setOllamaOrigin(null);
      }
      // A runtime that just started is tried now, not after the offline back-off.
      if (msg.origin !== null) embedRetryAt = 0;
      return;
    }
    try {
      if (msg.type === 'source-facts' || msg.type === 'sync-status' || msg.type === 'whatsapp-history') {
        const work = metadata(msg);
        metadataWork.add(work);
        void work.finally(() => metadataWork.delete(work));
        return;
      }
      if (msg.type === 'knowledge-query') {
        background?.abort(new Error('foreground-priority'));
        send({ id: msg.id, type: 'result', value: listScopedKnowledge(db, msg.generation, msg.request) });
        return;
      }
      if (msg.type === 'query') {
        runForeground(msg);
        return;
      }
      if (msg.type === 'counts') {
        // Foreground like a query: embedding yields, and the same busy() says the counts are lower bounds.
        background?.abort(new Error('foreground-priority'));
        validateRagRequest({ query: msg.query });
        send({
          id: msg.id,
          type: 'result',
          value: { ...countBySource(db, msg.query, undefined, undefined, msg.contactId), indexing: busy() },
        });
        return;
      }
      if (msg.type === 'rebuild') {
        setBusyTimeout(db, FOREGROUND_BUSY_MS);
        try {
          rebuildRagIndex(db);
        } finally {
          setBusyTimeout(db, BACKGROUND_BUSY_MS);
        }
      }
      send({ id: msg.id, type: 'result', value: status() });
    } catch (error) {
      send({
        id: msg.id,
        type: 'error',
        code: error instanceof Error && /^invalid-/.test(error.message) ? error.message : 'retrieval-unavailable',
      });
    }
  }

  async function tick(): Promise<void> {
    if (abort.signal.aborted) return;
    try {
      await stepRagIndex(db, abort.signal);
      const settings = config(db);
      if (settings && (Date.now() >= nextDiscovery || JSON.stringify(settings) !== lastConfig)) {
        discoverFiles(db, settings.policy.excluded, { ...importBounds(db), ...settings.windows });
        lastConfig = JSON.stringify(settings);
        nextDiscovery = Date.now() + 30000;
      }
    } catch {
      /* Durable work stays queued for the next tick. */
    }
    if (vecAvailable && !abort.signal.aborted) {
      try {
        reconcileVectors(db);
      } catch {
        /* Retried next tick. */
      }
      if (foreground.size === 0 && Date.now() >= embedRetryAt) {
        const controller = new AbortController();
        background = controller;
        try {
          await stepEmbed(db, embedding, controller.signal);
          if (!controller.signal.aborted) await embedFileChunks(db, embedding, controller.signal);
        } catch (error) {
          // Retry a busy database on the next tick for both message and file embeddings.
          if (!controller.signal.aborted && !isBusy(error))
            embedRetryAt =
              Date.now() + EMBED_RETRY_MS; /* Model offline: chunks stay unembedded, search stays lexical. */
        } finally {
          background = null;
        }
      }
      try {
        drainVecCleanup(db);
      } catch {
        /* Journal remains; the query join already hides these chunks. */
      }
    }
    if (!abort.signal.aborted) timer = setTimeout(start, busy() ? 100 : 1000);
  }
  function start(): void {
    running = tick().finally(() => {
      running = undefined;
    });
  }
  timer = setTimeout(start, 0);
  return {
    handle(msg) {
      respond(msg);
      if (!running) {
        if (timer) clearTimeout(timer);
        start();
      }
    },
    async stop() {
      abort.abort();
      background?.abort();
      for (const controller of foreground.values()) controller.abort();
      if (timer) clearTimeout(timer);
      await running;
      await Promise.allSettled(metadataWork);
    },
  };
}

interface ParentPort {
  on(event: 'message', callback: (event: { data: RetrievalRequest }) => void): void;
  postMessage(reply: RetrievalReply): void;
}
const port = (process as NodeJS.Process & { parentPort?: ParentPort }).parentPort;
if (port) {
  process.on('unhandledRejection', (reason) => {
    console.error('[retrieval-worker] unhandled rejection, exiting:', describeSyncError(reason));
    process.exit(1);
  });
  const path = process.env.BRIEF_RETRIEVAL_DB;
  if (!path) throw Error('retrieval-path-missing');
  try {
    setOllamaOrigin(process.env.BRIEF_EMBEDDING_ORIGIN ?? null);
  } catch {
    /* Not a loopback origin: none until main sends one. */
  }
  const db = open(path);
  const worker = createRetrievalWorker(db, (reply) => port.postMessage(reply));
  port.on('message', (event) => worker.handle(event.data));
  process.on('SIGTERM', () => {
    void worker.stop().finally(() => {
      db.close();
      process.exit(0);
    });
  });
}
