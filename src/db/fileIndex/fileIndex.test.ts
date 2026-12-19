import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { runRagSearch } from '../rag/search';
import { discoverFiles, savePage, reserveAnalysis, claimPage } from './queue';
import { readFileEvidence, fileCoverage } from './read';
import { fakeEmbedder, fakeVec, withVec, enableNomic, indexAll } from '../rag/testing';
import { configure, coverageBySource } from './queue';
import { embedFileChunks, searchFiles } from './search';
let db: Db;
beforeEach(() => {
  db = open(':memory:');
  db.prepare(
    "INSERT INTO knowledge_added_files VALUES('one','test.pdf','application/pdf',20,?,'dev','ino','ready',123,123)",
  ).run('b'.repeat(64));
});
afterEach(() => db.close());
it('distinguishes local coverage from exhausted or incomplete provider work', () => {
  const policy = { vendor: 'openai', model: 'gpt-4o-mini', paused: false, excluded: [], allowance: 1 };
  configure(db, policy, {}, 'test');
  discoverFiles(db, [], {});
  savePage(db, claimPage(db)!, {
    nativeText: 'Local transcript',
    description: '',
    ocr: '',
    status: 'Monthly request limit reached',
    model: 'Native text',
    pageCount: 1,
    vector: null,
  });
  expect(coverageBySource(db)[0]).toMatchObject({
    local: 1,
    complete: 0,
    provider: 0,
    oldestLocal: 123,
    oldest: null,
    newestGap: 123,
  });
  db.exec("UPDATE file_index_pages SET description='A river',status='ready',model='anthropic/claude-haiku-4-5'");
  expect(coverageBySource(db)[0]).toMatchObject({ complete: 1, provider: 0, oldestProvider: null });
});
it('ranks the local text and visual vectors separately, applies phrase exclusions and invalidates a changed recipe', async () => {
  withVec(db);
  enableNomic(db);
  await indexAll(db, fakeEmbedder());
  const policy = { paused: false, excluded: [], vendor: null, model: '', allowance: null };
  configure(db, policy, {}, 'test');
  discoverFiles(db, [], {});
  savePage(db, claimPage(db)!, {
    nativeText: '',
    ocr: '1049',
    description: 'lagoon',
    model: 'fixture',
    status: 'ready',
    pageCount: 1,
    vector: Array.from(fakeVec('palms')),
    recipe: 'test',
  });
  await embedFileChunks(db, fakeEmbedder(), new AbortController().signal);
  const find = (text: string, query: string) => searchFiles(db, text, 5, fakeVec(query));
  expect(find('tropical', 'palms')[0]?.matchedBy).toBe('visual');
  expect(find('tropical', 'lagoon')[0]?.matchedBy).toBe('text');
  expect(find('"1050"', 'palms')).toEqual([]);
  // Windows ARM64, pinned Nomic pair. Screenshot queries peaked near .065 and unrelated controls near .035.
  const query = new Float32Array(768);
  query[0] = 1;
  const visualHits = (cosine: number) => {
    const image = new Float32Array(768);
    image[0] = cosine;
    image[1] = Math.sqrt(1 - cosine * cosine);
    db.prepare('UPDATE file_index_pages SET vision=?').run(Buffer.from(image.buffer));
    return searchFiles(db, 'screenshot', 5, query);
  };
  db.exec('SAVEPOINT visual_only; UPDATE file_index_chunks SET vector=NULL');
  expect(visualHits(0.035)).toEqual([]);
  expect(visualHits(0.065)[0]?.matchedBy).toBe('visual');
  db.exec('ROLLBACK TO visual_only; RELEASE visual_only');
  configure(db, policy, {}, 'new');
  expect(find('tropical', 'palms')).toEqual([]);
  expect(find('tropical', 'lagoon')).toHaveLength(1);
});
it('groups pages, applies quotes to one field, and rejects stale file references', () => {
  discoverFiles(db, [], {});
  const file = claimPage(db)!;
  const data = {
    nativeText: 'First section',
    ocr: 'Pacific lagoon',
    description: 'green crater at dawn',
    model: 'fixture',
    status: 'ready' as const,
    pageCount: 2,
    vector: null,
  };
  savePage(db, file, data);
  savePage(db, claimPage(db)!, { ...data, ocr: 'Pacific surfing' });
  const search = (text: string) => runRagSearch(db, text, 8, 'lexical', null).files ?? [];
  expect(search('Pacific')).toHaveLength(1);
  expect(search('Pacific')[0]?.pages.sort()).toEqual([1, 2]);
  expect(search('"Pacific surfing"')[0]?.page).toBe(2);
  expect(search('"lagoon green"')).toEqual([]);
  expect(readFileEvidence(db, file.id, file.revision, 1)?.nativeText).toBe('First section');
  expect(fileCoverage(db, { contactId: 'unrelated' }).files).toBe(0);
  db.prepare('DELETE FROM knowledge_added_files').run();
  expect(readFileEvidence(db, file.id, file.revision, 1)).toBeNull();
  expect(search('Pacific')).toEqual([]);
});
it('counts dispatches durably across retries and month boundaries', () => {
  expect(reserveAnalysis(db, 1, new Date(2026, 0, 31))).toBe(true);
  expect(reserveAnalysis(db, 1, new Date(2026, 0, 31))).toBe(false);
  expect(reserveAnalysis(db, 1, new Date(2026, 1, 1))).toBe(true);
});
it('invalidates excluded work and refuses the late result', () => {
  discoverFiles(db, [], {});
  const file = claimPage(db)!;
  discoverFiles(db, ['added'], {});
  expect(
    savePage(db, file, {
      nativeText: 'private',
      ocr: '',
      description: '',
      model: '',
      status: 'ready',
      pageCount: 1,
      vector: null,
    }),
  ).toBe(false);
  expect(fileCoverage(db).files).toBe(0);
});
