import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { lexicalSearch, runRagSearch } from './search';
import { enableNomic, fakeEmbedder, fakeVec, indexAll, seedUpstreamFixtures, withVec } from './testing';

// Ported from sqlite-rag-mcp tests/test_index_and_search.py: the same seven
// documents, queries and expected top-1 sources.
let db: Db, files: Map<string, string>;
const top = (result: ReturnType<typeof runRagSearch>): string | undefined => files.get(result.hits[0]?.recordId ?? '');

describe('Ollama down (lexical)', () => {
  beforeEach(async () => {
    db = withVec(open(':memory:'));
    files = seedUpstreamFixtures(db);
    await indexAll(db);
  });
  afterEach(() => db.close());

  it('indexes every fixture without embeddings', () => {
    expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 7 });
    expect((db.prepare('SELECT count(*) n FROM rag_chunks').get() as { n: number }).n).toBeGreaterThan(0);
    expect(db.prepare('SELECT count(*) n FROM rag_chunks WHERE embedded=1').get()).toEqual({ n: 0 });
  });

  it('hybrid falls back to lexical when the query cannot be embedded', () => {
    const out = runRagSearch(db, 'kubernetes readiness probe', 5, 'hybrid', null, 'model-unavailable');
    expect(out.modeRequested).toBe('hybrid');
    expect(out.modeUsed).toBe('lexical');
    expect(out.warning).toBe('model-unavailable');
    expect(top(out)).toBe('deployment.md');
  });

  it('semantic falls back to lexical', () => {
    const out = runRagSearch(db, 'cache invalidation strategies', 5, 'semantic', null, 'model-disabled');
    expect(out.modeUsed).toBe('lexical');
    expect(out.warning).toBe('model-disabled');
    expect(top(out)).toBe('caching.md');
  });

  it('explicit lexical mode has no warning', () => {
    const out = runRagSearch(db, 'oauth device flow token', 3, 'lexical', null);
    expect(out.modeUsed).toBe('lexical');
    expect(out.warning).toBeUndefined();
    expect(top(out)).toBe('authentication.md');
  });

  it('never raises on a malformed query', () => {
    for (const query of ['"unbalanced AND (', '---', 'e-mails*', '   ', 'NOT OR'])
      expect(Array.isArray(runRagSearch(db, query, 8, 'lexical', null).hits)).toBe(true);
  });

  it('returns the chunk that holds the words', () => {
    const out = runRagSearch(db, 'scrypt hashed tokens', 1, 'lexical', null);
    expect(top(out)).toBe('authentication.md');
    // upstream checks get_chunk's full text, not the snippet.
    expect(lexicalSearch(db, 'scrypt hashed tokens', 1)[0]!.text).toContain('scrypt');
  });
});

describe('Ollama up (fake embedder)', () => {
  beforeEach(async () => {
    db = withVec(open(':memory:'));
    files = seedUpstreamFixtures(db);
    enableNomic(db);
    await indexAll(db, fakeEmbedder());
  });
  afterEach(() => db.close());

  it('embeds every chunk', () => {
    const { n, e } = db.prepare('SELECT count(*) n,sum(embedded) e FROM rag_chunks').get() as { n: number; e: number };
    expect(e).toBe(n);
    expect(db.prepare('SELECT count(*) n FROM rag_vec').get()).toEqual({ n });
  });

  it('semantic search', () => {
    const out = runRagSearch(
      db,
      'cache invalidation TTL versioned keys',
      5,
      'semantic',
      fakeVec('cache invalidation TTL versioned keys'),
    );
    expect(out.modeUsed).toBe('semantic');
    expect(out.warning).toBeUndefined();
    expect(top(out)).toBe('caching.md');
    expect(out.hits[0]!.matchedBy).toBe('semantic');
  });

  it('hybrid search fuses both rankers', () => {
    const query = 'docker kubernetes deployment probes';
    const out = runRagSearch(db, query, 5, 'hybrid', fakeVec(query));
    expect(out.modeUsed).toBe('hybrid');
    expect(top(out)).toBe('deployment.md');
    expect(out.hits.some((h) => h.matchedBy === 'semantic+lexical')).toBe(true);
  });

  it('re-indexing unchanged records writes nothing and embeds nothing', async () => {
    const before = db.prepare('SELECT id,embedded FROM rag_chunks ORDER BY id').all();
    db.prepare("UPDATE rag_account_state SET enumerated=0,after_id=''").run();
    const embedder = fakeEmbedder();
    await indexAll(db, embedder);
    expect(db.prepare('SELECT id,embedded FROM rag_chunks ORDER BY id').all()).toEqual(before);
    expect(embedder.calls).toBe(0);
    expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 7 });
  });
});
