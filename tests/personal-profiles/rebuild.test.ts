/**
 * add-personal-test-profiles task 5.1: the rebuild step (design D8) builds the search index of a fixture again with
 * the retrieval worker's own owners (src/db/rag/indexer.ts, src/db/rag/embed.ts). The fixture is a generated profile,
 * sampled and anonymized, in the temporary folder. No case calls an embedding runtime: the vector case uses the fake
 * embedder of the rag tests.
 */
import Database from 'better-sqlite3';
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enableNomic, fakeEmbedder } from '../../src/db/rag/testing';
import { runRagSearch } from '../../src/db/rag/search';
import { loadSqliteVec } from '../../src/main/sqliteVecExtension';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { anonymizeProfile } from '../../scripts/personal-profiles/anonymize';
import { rebuildSearchIndex } from '../../scripts/personal-profiles/rebuild';
import { sampleProfile } from '../../scripts/personal-profiles/sample';
import { makeGeneratedProfile } from './generatedProfile';

const KEY = Buffer.alloc(32, 5);
let root = '';
let fixture = '';

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-rebuild-')));
  fixture = join(root, 'fixture');
  await makeGeneratedProfile(fixture);
  sampleProfile(fixture, { fraction: 0.5, key: KEY, sourceKinds: SOURCE_KINDS });
  await anonymizeProfile(fixture, { key: KEY });
}, 60_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

let copies = 0;
function copyOfFixture(): string {
  const dir = join(root, `copy-${++copies}`);
  cpSync(fixture, dir, { recursive: true });
  return dir;
}

const count = (db: Database.Database, sql: string): number => (db.prepare(sql).get() as { n: number }).n;

describe('rebuildSearchIndex', () => {
  it('builds the full-text index again, so a word of a fixture message finds that message', async () => {
    const dir = copyOfFixture();
    const before = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(count(before, 'SELECT count(*) AS n FROM rag_documents')).toBe(0);
    const message = before
      .prepare("SELECT record_id, body FROM gmail_messages WHERE body_format='text' AND length(body)>20 LIMIT 1")
      .get() as { record_id: string; body: string };
    before.close();
    const word = message.body.match(/\p{L}{6,}/u)![0];

    const report = await rebuildSearchIndex(dir);
    expect(report.vectors).toBe(false);
    // The file index needs the app's OCR, PDF and vision runtime: the step leaves it empty and says so.
    expect(report.fileIndex).toBe(false);
    expect(report.fileIndexReason).toBe('no-file-index-runtime');
    expect(report.documents).toBeGreaterThan(0);
    expect(report.chunks).toBeGreaterThanOrEqual(report.documents);
    // The app reads every fixture record: no search document failed.
    expect(report.failed).toBe(0);
    expect(existsSync(join(dir, 'brief.db-wal'))).toBe(false);
    expect(existsSync(join(dir, 'brief.db-shm'))).toBe(false);

    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    const result = runRagSearch(db, word, 20, 'lexical', null);
    expect(result.hits.map((hit) => hit.recordId)).toContain(message.record_id);
    db.close();
  }, 60_000);

  it('leaves no free page and no bytes of deleted rows, so the leak check reads only live values', async () => {
    const dir = copyOfFixture();
    const marker = 'zephyrstale'.repeat(400);
    const db = new Database(join(dir, 'brief.db'));
    db.pragma('secure_delete = OFF');
    db.exec('CREATE TABLE scratch(x TEXT)');
    db.prepare('INSERT INTO scratch VALUES(?)').run(marker);
    db.exec('DROP TABLE scratch');
    db.close();
    await rebuildSearchIndex(dir);
    const after = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(after.pragma('freelist_count', { simple: true })).toBe(0);
    after.close();
    expect(readFileSync(join(dir, 'brief.db')).includes('zephyrstale')).toBe(false);
  }, 60_000);

  it('returns vectors: false when the model is enabled and no embedding runtime is given', async () => {
    const dir = copyOfFixture();
    const db = new Database(join(dir, 'brief.db'));
    enableNomic(db);
    db.close();
    const report = await rebuildSearchIndex(dir, { embedder: null });
    expect(report.vectors).toBe(false);
    expect(report.documents).toBeGreaterThan(0);
  }, 60_000);

  it('builds the vectors with an embedding runtime when the model is enabled', async () => {
    const dir = copyOfFixture();
    const writer = new Database(join(dir, 'brief.db'));
    enableNomic(writer);
    writer.close();
    const report = await rebuildSearchIndex(dir, { embedder: fakeEmbedder() });
    expect(report.vectors).toBe(true);
    // An embedding runtime is not the file index runtime: the file index stays absent.
    expect(report.fileIndex).toBe(false);
    const db = new Database(join(dir, 'brief.db'), { readonly: true });
    expect(count(db, 'SELECT count(*) AS n FROM file_index_files')).toBe(0);
    loadSqliteVec(db);
    expect(count(db, 'SELECT count(*) AS n FROM rag_vec')).toBe(report.chunks);
    expect(count(db, 'SELECT count(*) AS n FROM rag_chunks WHERE embedded=0')).toBe(0);
    db.close();
  }, 60_000);
});
