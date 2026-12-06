import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { open, type Db } from '../src/db/index';
import { withVec, enableNomic, fakeEmbedder, fakeVec, seedRecord, indexAll } from '../src/db/rag/testing';
import { runRagSearch } from '../src/db/rag/search';

it.skipIf(process.platform !== 'win32')(
  'native sqlite-vec executes semantic retrieval from a Unicode NTFS profile after reopen',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'brief-vectors-Ω & '));
    let db: Db | undefined;
    try {
      const file = join(root, 'brief.db');
      db = withVec(open(file));
      expect(db.prepare('SELECT vec_version()').pluck().get()).toMatch(/^v?\d+\./);
      const record = seedRecord(db, 'gmail', 'windows-semantic', {
        edit: (p) => {
          p.title = 'Native zeppelin';
          p.body = 'zeppelin retrieval';
        },
      });
      enableNomic(db);
      const embedder = fakeEmbedder();
      await indexAll(db, embedder);
      expect(embedder.calls).toBeGreaterThan(0);
      expect(db.prepare('SELECT count(*) FROM rag_vec').pluck().get()).toBeGreaterThan(0);
      expect(runRagSearch(db, 'zeppelin', 10, 'semantic', fakeVec('zeppelin')).hits.map((h) => h.recordId)).toContain(
        record.id,
      );
      db.close();
      db = undefined;
      db = withVec(open(file));
      expect(runRagSearch(db, 'zeppelin', 10, 'semantic', fakeVec('zeppelin')).hits.map((h) => h.recordId)).toContain(
        record.id,
      );
    } finally {
      db?.close();
      rmSync(root, { recursive: true, force: true, maxRetries: 4 });
    }
  },
);
