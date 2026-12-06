/** Quoted phrases constrain the meaning leg too (REV-29, complete-uat-ws05-search-drive D2). */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { fakeVec, indexAll, seedRecord, withVec } from './testing';
import { vecBlob } from './schema';
import { countBySource, runRagSearch } from './search';

let db: Db;
beforeEach(() => {
  db = withVec(open(':memory:'));
});
afterEach(() => db.close());

/** Every chunk's vector: near the query when `near(text)` says so, far otherwise. */
function embed(near: (text: string) => boolean): void {
  const chunks = db.prepare('SELECT id,text FROM rag_chunks').all() as { id: number; text: string }[];
  const insert = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const row of chunks) insert.run(BigInt(row.id), vecBlob(fakeVec(near(row.text) ? 'budget review' : 'ramen')));
}

const ids = (query: string, mode: 'semantic' | 'hybrid', k = 8) =>
  runRagSearch(db, query, k, mode, fakeVec('budget review')).hits.map((h) => h.recordId);

// Value: protects=a record found only by meaning never answers a quoted query; fails_when=the semantic leg ignores phrases; why_new=REV-29; seam=none
it('meaning-only record excluded under a phrase, kept unquoted', async () => {
  seedRecord(db, 'apple-notes', 'meaning', {
    edit: (p) => {
      p.title = 'Quarterly costs';
      p.body = 'we went through the spending plan';
    },
  });
  seedRecord(db, 'apple-notes', 'phrase', {
    edit: (p) => {
      p.title = 'Friday';
      p.body = 'the budget review is on Friday';
    },
  });
  await indexAll(db);
  embed((text) => text.includes('spending'));
  expect(ids('budget review', 'semantic')).toContain('apple-notes:meaning');
  expect(ids('"budget review"', 'semantic')).toEqual(['apple-notes:phrase']);
  expect(ids('"budget review"', 'hybrid')).toEqual(['apple-notes:phrase']);
});

// Value: protects=a phrase record still answers when 40 nearer chunks lack the phrase; fails_when=the phrase is applied after the global KNN pool; why_new=REV-29; seam=none
it('phrase applied before KNN limit', async () => {
  for (let i = 0; i < 40; i++)
    seedRecord(db, 'gmail', `decoy-${i}`, {
      edit: (p) => {
        p.title = `decoy ${i}`;
        p.body = 'budget meeting and a review later';
      },
    });
  seedRecord(db, 'gmail', 'target', {
    edit: (p) => {
      p.title = 'target';
      p.body = 'budget review';
    },
  });
  await indexAll(db);
  embed((text) => text.includes('decoy'));
  expect(ids('budget review', 'semantic', 30)).not.toContain('gmail:target');
  expect(ids('"budget review"', 'semantic', 30)).toEqual(['gmail:target']);
});

// Value: protects=the row's excerpt shows the phrase even when a nearer chunk of the same record lacks it; fails_when=collapse keeps the meaning chunk's snippet; why_new=REV-29; seam=none
it('snippet from a phrase chunk', async () => {
  const filler = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} about spending plans ${'x '.repeat(140)}`);
  seedRecord(db, 'apple-notes', 'long', {
    edit: (p) => {
      p.title = 'Long note';
      p.body = [...filler, 'At the end: the budget review happens on Friday.'].join('\n\n');
    },
  });
  await indexAll(db);
  expect(
    db.prepare("SELECT count(*) FROM rag_chunks WHERE record_id='apple-notes:long'").pluck().get(),
  ).toBeGreaterThan(1);
  embed((text) => !text.includes('budget review'));
  const [hit] = runRagSearch(db, '"budget review"', 8, 'hybrid', fakeVec('budget review')).hits;
  expect(hit?.recordId).toBe('apple-notes:long');
  expect(hit?.snippet).toContain('budget review');
});

// Review finding 3: several phrases are required per record, not per chunk.
it('two phrases in different chunks of one record still match', async () => {
  const filler = Array.from({ length: 12 }, (_, i) => `Paragraph ${i} about other things ${'x '.repeat(140)}`);
  seedRecord(db, 'apple-notes', 'split', {
    edit: (p) => {
      p.title = 'Split note';
      p.body = ['The q3 plan opens here.', ...filler, 'At the end: the budget review happens on Friday.'].join('\n\n');
    },
  });
  seedRecord(db, 'apple-notes', 'one', {
    edit: (p) => {
      p.title = 'One phrase';
      p.body = 'Only the budget review is here.';
    },
  });
  await indexAll(db);
  embed(() => true);
  for (const mode of ['semantic', 'hybrid'] as const)
    expect(ids('"q3 plan" "budget review"', mode)).toEqual(['apple-notes:split']);
  expect(runRagSearch(db, '"q3 plan" "budget review"', 8, 'lexical', null).hits.map((h) => h.recordId)).toEqual([
    'apple-notes:split',
  ]);
  expect(countBySource(db, '"q3 plan" "budget review"').counts).toEqual({ 'apple-notes': 1 });
});
