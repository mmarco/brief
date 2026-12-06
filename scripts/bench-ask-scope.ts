/** Reproducible isolated scoped-search benchmark; never opens a user profile. */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db/index';
import { fakeVec, indexAll, seedRecord, withVec } from '../src/db/rag/testing';
import { vecBlob } from '../src/db/rag/schema';
import { runRagSearch } from '../src/db/rag/search';
import type { RagScope } from '../src/shared/web/ragSearch';

const recordCount = Number(process.env.BRIEF_SCOPE_BENCH_RECORDS ?? 300);
if (!Number.isSafeInteger(recordCount) || recordCount < 10 || recordCount > 100_000)
  throw new Error('Invalid synthetic benchmark record count');
const narrowStart = Math.floor(recordCount * 0.9);
const dir = mkdtempSync(join(tmpdir(), 'brief-scope-bench-'));
const db = withVec(open(join(dir, 'brief.db')));
try {
  for (let i = 0; i < recordCount; i++) {
    seedRecord(db, i < narrowStart ? 'gmail' : 'apple-notes', `bench-${i}`, {
      edit: (p) => {
        p.title = `Needle project ${i}`;
        p.body = `Needle project ${i} planning note and timeline.`;
      },
    });
  }
  await indexAll(db);
  const chunks = db.prepare('SELECT id,record_id FROM rag_chunks ORDER BY id').all() as {
    id: number;
    record_id: string;
  }[];
  const add = db.prepare('INSERT INTO rag_vec(rowid,embedding) VALUES(?,?)');
  for (const chunk of chunks) add.run(BigInt(chunk.id), vecBlob(fakeVec(chunk.record_id)));
  const checksum = (): string => {
    const hash = createHash('sha256');
    for (const table of [
      'source_accounts',
      'source_connections',
      'source_records',
      'gmail_messages',
      'apple_notes_notes',
    ])
      hash.update(JSON.stringify(db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()));
    return hash.digest('hex');
  };
  const before = checksum();
  const queries: Array<[string, RagScope | undefined, 'lexical' | 'hybrid']> = [
    ['global lexical', undefined, 'lexical'],
    ['narrow lexical', { sources: ['apple-notes'] }, 'lexical'],
    ['wide lexical', { sources: ['gmail', 'apple-notes'] }, 'lexical'],
    ['global hybrid', undefined, 'hybrid'],
    ['narrow hybrid', { sources: ['apple-notes'] }, 'hybrid'],
    ['wide hybrid', { sources: ['gmail', 'apple-notes'] }, 'hybrid'],
  ];
  const report = queries.map(([name, scope, mode]) => {
    const times: number[] = [];
    let ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const start = performance.now();
      const result = runRagSearch(
        db,
        'Needle project',
        8,
        mode,
        mode === 'hybrid' ? fakeVec('Needle project') : null,
        'model-unavailable',
        false,
        scope,
      );
      const duration = performance.now() - start;
      if (i > 0) times.push(duration);
      ids = result.hits.map((h) => h.recordId);
    }
    times.sort((a, b) => a - b);
    return {
      name,
      medianMs: Number(((times[2]! + times[3]!) / 2).toFixed(2)),
      maxMs: Number(times.at(-1)!.toFixed(2)),
      ids,
    };
  });
  const after = checksum();
  if (before !== after) throw new Error('Source tables changed during read-only benchmark');
  process.stdout.write(
    JSON.stringify(
      {
        profile: 'owned isolated synthetic',
        records: recordCount,
        chunks: chunks.length,
        sourceChecksumBefore: before,
        sourceChecksumAfter: after,
        report,
      },
      null,
      2,
    ) + '\n',
  );
} finally {
  db.close();
  rmSync(dir, { recursive: true, force: true });
}
