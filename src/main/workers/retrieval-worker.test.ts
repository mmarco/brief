import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../db/index';
import { createRetrievalWorker } from './retrieval-worker';
import type { RetrievalReply } from './retrieval-protocol';
import type { RagResult, RagStatus } from '../../shared/web/ragSearch';
import type { ChunkEmbedder } from '../../db/rag/embed';
import { enableNomic, fakeVec, indexAll, seedRecord } from '../../db/rag/testing';
import { loadSqliteVec } from '../sqliteVecExtension';
import { ollamaOrigin, setOllamaOrigin } from '../localOllama';

const result = (replies: RetrievalReply[], id: number): RagResult => {
  const reply = replies.find((r) => r.id === id);
  if (reply?.type !== 'result') throw Error(`no result for ${id}: ${JSON.stringify(reply)}`);
  return reply.value as RagResult;
};
/** An embedder that never finishes a document batch until aborted, and embeds queries at once. */
function blockingDocuments(): ChunkEmbedder & { entered: Promise<void>; aborted: () => boolean } {
  let enter!: () => void,
    aborted = false;
  const entered = new Promise<void>((r) => {
    enter = r;
  });
  return {
    entered,
    aborted: () => aborted,
    async embed(_id, inputs, kind, signal) {
      if (kind === 'document') {
        enter();
        await new Promise<void>((_resolve, reject) =>
          signal?.addEventListener(
            'abort',
            () => {
              aborted = true;
              reject(Error('aborted'));
            },
            { once: true },
          ),
        );
      }
      return inputs.map((t) => fakeVec(t));
    },
  };
}
async function seeded(): Promise<Db> {
  const db = open(':memory:');
  loadSqliteVec(db);
  seedRecord(db, 'apple-notes', 'one', {
    edit: (p) => {
      p.title = 'Lisbon offsite';
      p.body = 'We decided to hold the offsite in Lisbon.';
    },
  });
  seedRecord(db, 'gmail', 'two', {
    edit: (p) => {
      p.body = 'Budget review next week.';
    },
  });
  await indexAll(db);
  return db;
}

it('answers status, validates queries and rebuilds only derived data', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  const worker = createRetrievalWorker(db, (r) => replies.push(r));
  try {
    worker.handle({ id: 1, type: 'status' });
    worker.handle({ id: 2, type: 'query', request: { query: 'x', k: 51 } });
    worker.handle({ id: 3, type: 'query', request: { query: 'x', mode: 'fuzzy' as never } });
    await vi.waitFor(() => expect(replies.filter((r) => r.id <= 3)).toHaveLength(3));
    expect((replies.find((r) => r.id === 1) as { value: RagStatus }).value).toMatchObject({ semantic: 'disabled' });
    expect(replies.find((r) => r.id === 2)).toEqual({ id: 2, type: 'error', code: 'invalid-search-k' });
    expect(replies.find((r) => r.id === 3)).toEqual({ id: 3, type: 'error', code: 'invalid-search-mode' });
    const sources = db.prepare('SELECT * FROM source_records ORDER BY id').all();
    worker.handle({ id: 4, type: 'rebuild' });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 4)).toBe(true));
    expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(sources);
    await vi.waitFor(() => expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 2 }));
  } finally {
    await worker.stop();
    db.close();
  }
});

it('falls back to lexical with a reason and never an empty complete answer', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  const failing: ChunkEmbedder = {
    async embed() {
      throw Error('ollama down');
    },
  };
  const worker = createRetrievalWorker(db, (r) => replies.push(r), failing);
  try {
    worker.handle({ id: 1, type: 'query', request: { query: 'lisbon', mode: 'semantic' } });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 1)).toBe(true));
    expect(result(replies, 1)).toMatchObject({
      modeRequested: 'semantic',
      modeUsed: 'lexical',
      warning: 'model-disabled',
      hits: [{ recordId: 'apple-notes:one' }],
    });
    enableNomic(db);
    await vi.waitFor(() =>
      expect(db.prepare('SELECT vector_digest IS NOT NULL v FROM rag_model_state').get()).toEqual({ v: 1 }),
    );
    worker.handle({ id: 2, type: 'query', request: { query: 'lisbon' } });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 2)).toBe(true));
    expect(result(replies, 2)).toMatchObject({
      modeRequested: 'hybrid',
      modeUsed: 'lexical',
      warning: 'embedding-failed',
      hits: [{ recordId: 'apple-notes:one' }],
    });
    worker.handle({ id: 3, type: 'query', request: { query: 'lisbon', mode: 'lexical' } });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 3)).toBe(true));
    expect(result(replies, 3).warning).toBeUndefined();
  } finally {
    await worker.stop();
    db.close();
  }
});

it('preserves scope through worker queries and keyword fallback', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  const worker = createRetrievalWorker(db, (r) => replies.push(r));
  try {
    worker.handle({
      id: 1,
      type: 'query',
      request: { query: 'lisbon', mode: 'hybrid', scope: { sources: ['gmail'] } },
    });
    worker.handle({
      id: 2,
      type: 'query',
      request: { query: 'lisbon', mode: 'lexical', scope: { sources: ['apple-notes'] } },
    });
    await vi.waitFor(() => expect(replies.filter((r) => r.id === 1 || r.id === 2)).toHaveLength(2));
    expect(result(replies, 1)).toMatchObject({ modeUsed: 'lexical', warning: 'model-disabled', hits: [] });
    expect(result(replies, 2).hits.map((hit) => hit.recordId)).toEqual(['apple-notes:one']);
  } finally {
    await worker.stop();
    db.close();
  }
});

it('serves hybrid results once chunks are embedded and reports indexing until then', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  enableNomic(db);
  const worker = createRetrievalWorker(db, (r) => replies.push(r), {
    async embed(_id, inputs) {
      return inputs.map((t) => fakeVec(t));
    },
  });
  try {
    await vi.waitFor(() =>
      expect(db.prepare('SELECT count(*) n FROM rag_chunks WHERE embedded=0').get()).toEqual({ n: 0 }),
    );
    worker.handle({ id: 1, type: 'query', request: { query: 'offsite lisbon' } });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 1)).toBe(true));
    expect(result(replies, 1)).toMatchObject({ modeUsed: 'hybrid', indexing: false });
    expect(result(replies, 1).hits[0]).toMatchObject({ recordId: 'apple-notes:one', matchedBy: 'semantic+lexical' });
    seedRecord(db, 'gmail', 'three', {
      edit: (p) => {
        p.body = 'fresh mail';
      },
    });
    worker.handle({ id: 2, type: 'query', request: { query: 'fresh', mode: 'lexical' } });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 2)).toBe(true));
    expect(result(replies, 2).indexing).toBe(true);
  } finally {
    await worker.stop();
    db.close();
  }
});

it('lets a foreground query preempt background embedding and answer quickly', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  enableNomic(db);
  const embedder = blockingDocuments();
  const worker = createRetrievalWorker(db, (r) => replies.push(r), embedder);
  try {
    await embedder.entered;
    const began = performance.now();
    worker.handle({ id: 1, type: 'status' });
    worker.handle({ id: 2, type: 'query', request: { query: 'budget', mode: 'lexical' } });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 2)).toBe(true));
    expect(performance.now() - began).toBeLessThan(500);
    expect(embedder.aborted()).toBe(true);
    expect(result(replies, 2).hits.map((h) => h.recordId)).toEqual(['gmail:two']);
  } finally {
    await worker.stop();
    db.close();
  }
});

it('drops a cancelled query and answers the newer one', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  enableNomic(db);
  const releases: Array<() => void> = [];
  const worker = createRetrievalWorker(db, (r) => replies.push(r), {
    async embed(_id, inputs, kind) {
      if (kind === 'query') await new Promise<void>((resolve) => releases.push(resolve));
      return inputs.map((t) => fakeVec(t));
    },
  });
  try {
    await vi.waitFor(() =>
      expect(db.prepare('SELECT count(*) n FROM rag_chunks WHERE embedded=0').get()).toEqual({ n: 0 }),
    );
    worker.handle({ id: 21, type: 'query', request: { query: 'budg' } });
    worker.handle({ id: 22, type: 'query', request: { query: 'budget' } });
    await vi.waitFor(() => expect(releases).toHaveLength(2));
    worker.handle({ id: 0, type: 'cancel', requestId: 21 });
    releases[0]!();
    releases[1]!();
    await vi.waitFor(() => expect(replies.some((r) => r.id === 22)).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(replies.some((r) => r.id === 21)).toBe(false);
  } finally {
    await worker.stop();
    db.close();
  }
});

it('yields metadata between accounts and serves lexical queries before the metadata completes', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  const before = db.prepare('SELECT * FROM source_records ORDER BY id').all();
  const worker = createRetrievalWorker(db, (r) => replies.push(r));
  try {
    worker.handle({ id: 10, type: 'source-facts' });
    worker.handle({ id: 11, type: 'sync-status' });
    worker.handle({ id: 12, type: 'whatsapp-history' });
    worker.handle({ id: 13, type: 'query', request: { query: 'budget', mode: 'lexical' } });
    expect(replies.findIndex((r) => r.id === 13)).toBeGreaterThanOrEqual(0);
    expect(replies.some((r) => r.id === 10)).toBe(false);
    expect(result(replies, 13).hits.length).toBeGreaterThan(0);
    expect(result(replies, 13).modeUsed).toBe('lexical');
    await vi.waitFor(() => expect(replies.filter((r) => r.id >= 10)).toHaveLength(4));
    const facts = replies.find((r) => r.id === 10)!;
    expect(facts.type).toBe('result');
    expect(JSON.stringify(facts)).not.toMatch(/Budget review|Lisbon offsite|bodyMd|storePath/);
    expect(db.prepare('SELECT * FROM source_records ORDER BY id').all()).toEqual(before);
  } finally {
    await worker.stop();
    db.close();
  }
});

it('answers keyword counts per source kind with the indexing flag, and refuses an oversized query', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  const worker = createRetrievalWorker(db, (r) => replies.push(r));
  try {
    worker.handle({ id: 1, type: 'counts', query: 'lisbon budget' });
    worker.handle({ id: 2, type: 'counts', query: 'x'.repeat(600) });
    worker.handle({ id: 3, type: 'counts', query: '!!!' });
    await vi.waitFor(() => expect(replies.filter((r) => r.id <= 3)).toHaveLength(3));
    expect(replies.find((r) => r.id === 1)).toEqual({
      id: 1,
      type: 'result',
      value: { counts: { 'apple-notes': 1, gmail: 1 }, capped: [], indexing: false },
    });
    expect(replies.find((r) => r.id === 2)).toEqual({ id: 2, type: 'error', code: 'invalid-search-query' });
    expect(replies.find((r) => r.id === 3)).toEqual({
      id: 3,
      type: 'result',
      value: { counts: {}, capped: [], indexing: false },
    });
  } finally {
    await worker.stop();
    db.close();
  }
});

it('takes the embedding runtime origin from main, replies nothing, and retries embedding at once on a new origin', async () => {
  const db = await seeded();
  const replies: RetrievalReply[] = [];
  let calls = 0;
  const failing: ChunkEmbedder = {
    async embed() {
      calls++;
      throw Error('runtime gone');
    },
  };
  const worker = createRetrievalWorker(db, (r) => replies.push(r), failing);
  try {
    enableNomic(db);
    await vi.waitFor(() => expect(calls).toBeGreaterThan(0));
    const before = calls;
    worker.handle({ id: 0, type: 'embedding-origin', origin: 'http://127.0.0.1:50001' });
    expect(ollamaOrigin()).toBe('http://127.0.0.1:50001');
    // Without the new origin the next attempt would wait EMBED_RETRY_MS (30 s).
    await vi.waitFor(() => expect(calls).toBeGreaterThan(before));
    worker.handle({ id: 0, type: 'embedding-origin', origin: 'http://192.168.1.2:11434' });
    expect(ollamaOrigin()).toBeNull();
    worker.handle({ id: 0, type: 'embedding-origin', origin: null });
    expect(ollamaOrigin()).toBeNull();
    expect(replies.filter((r) => r.id === 0)).toEqual([]);
  } finally {
    await worker.stop();
    setOllamaOrigin(null);
    db.close();
  }
});

// Value: protects=Settings status reads while another process holds the database write lock (a heavy import);
// fails_when=an index write of the worker waits for the lock on the worker's thread, so a status read passes its 5 s
// limit; why_new=the status was unavailable during a backfill; seam=worker handle
it('answers a status read while another connection holds the write lock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'brief-retrieval-'));
  const db = open(join(dir, 'brief.db'));
  const writer = open(join(dir, 'brief.db'));
  const replies: RetrievalReply[] = [];
  let worker: ReturnType<typeof createRetrievalWorker> | undefined;
  try {
    seedRecord(db, 'apple-notes', 'one', {
      edit: (p) => {
        p.title = 'Lisbon offsite';
      },
    });
    worker = createRetrievalWorker(db, (r) => replies.push(r));
    writer.exec('BEGIN IMMEDIATE');
    const start = Date.now();
    worker.handle({ id: 20, type: 'sync-status' });
    await vi.waitFor(() => expect(replies.some((r) => r.id === 20)).toBe(true), { timeout: 8000 });
    expect(Date.now() - start).toBeLessThan(2000);
    expect(replies.find((r) => r.id === 20)?.type).toBe('result');
    // The index work stays queued and completes after the other writer commits.
    writer.exec('COMMIT');
    await vi.waitFor(() => expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 1 }), {
      timeout: 8000,
    });
  } finally {
    if (writer.inTransaction) writer.exec('ROLLBACK');
    await worker?.stop();
    writer.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);
