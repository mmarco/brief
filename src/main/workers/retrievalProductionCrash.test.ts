import { beforeAll, afterAll, it, expect } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, rmSync, writeFileSync, unlinkSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../../db/index';
import { ensureSourceAccount } from '../../db/source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../../db/source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { activateRagModel } from '../../db/rag/model';
import { loadSqliteVec } from '../sqliteVecExtension';

// Explicit real-model QA only: ordinary unit runs never require Ollama or a download.
const realIt = process.env.BRIEF_REAL_SEMANTIC_CRASH_QA === '1' ? it : it.skip;
let bundle: string;
beforeAll(async () => {
  mkdirSync('node_modules/.cache', { recursive: true });
  bundle = mkdtempSync(resolve('node_modules/.cache/retrieval-production-crash-'));
  await build({
    entryPoints: {
      parent: resolve('src/main/testing/retrievalWorkerCrashElectron.ts'),
      worker: resolve('src/main/workers/retrieval-worker.ts'),
    },
    outdir: bundle,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    plugins: [
      {
        name: 'sql-raw',
        setup(builder) {
          builder.onResolve({ filter: /\.sql\?raw$/ }, (args) => ({
            path: resolve(dirname(args.importer), args.path.slice(0, -4)),
            namespace: 'sql-raw',
          }));
          builder.onLoad({ filter: /.*/, namespace: 'sql-raw' }, (args) => ({
            contents: `export default ${JSON.stringify(readFileSync(args.path, 'utf8'))}`,
            loader: 'js',
          }));
        },
      },
    ],
  });
});
afterAll(() => rmSync(bundle, { recursive: true, force: true }));
async function until(check: () => boolean, timeoutMs = 30000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(check()).toBe(true);
}
function launch(dir: string): { closed: Promise<void>; stop: () => Promise<void> } {
  const child = spawn(
    electronPath as unknown as string,
    [join(bundle, 'parent.mjs'), dir, join(bundle, 'worker.mjs'), `--user-data-dir=${join(dir, 'electron')}`],
    { stdio: 'ignore' },
  );
  const closed = new Promise<void>((resolve) => child.on('close', () => resolve()));
  return {
    closed,
    stop: async () => {
      writeFileSync(join(dir, 'kill-worker'), 'yes');
      await until(() => existsSync(join(dir, 'worker-exited')), 15000);
      await closed;
    },
  };
}
const count = (db: ReturnType<typeof open>, sql: string): number => (db.prepare(sql).get() as { n: number }).n;
realIt(
  'keeps whole chunk sets and resumes Nomic embedding after SIGKILL of the production retrieval utility process',
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'retrieval-production-crash-')),
      db = open(join(dir, 'db'));
    loadSqliteVec(db);
    const account = ensureSourceAccount(db, 'gmail', 'isolated');
    const record: SourceRecord = {
      id: 'r',
      account_id: account.id,
      native_key: 'x',
      kind: 'gmail',
      revision: 1,
      input_hash: '',
      payload_hash: '',
      normalization_version: 1,
      state: 'live',
    };
    const base = fixturePayload('x', 'gmail');
    if (base.source !== 'gmail') throw Error('fixture-source');
    const payload = {
      ...base,
      body: Array.from({ length: 60 }, (_, i) => `paragraph ${i} ` + 'alpha beta gamma delta '.repeat(40)).join('\n\n'),
    };
    db.transaction(() => {
      putSourceRecord(db, record);
      RETRIEVAL_REPOSITORIES.gmail.write(db, record, { payload, normalized: normalizeContent(payload) });
    })();
    activateRagModel(db, 'nomic-embed-text-v1.5');
    let run: ReturnType<typeof launch> | undefined;
    try {
      run = launch(dir);
      await until(() => existsSync(join(dir, 'worker-ready')));
      await until(() => count(db, 'SELECT count(*) n FROM rag_chunks WHERE embedded=1') > 0, 60000);
      await run.stop();
      const chunks = count(db, 'SELECT count(*) n FROM rag_chunks');
      expect(chunks).toBeGreaterThan(16);
      expect(count(db, 'SELECT count(*) n FROM rag_vec')).toBe(
        count(db, 'SELECT count(*) n FROM rag_chunks WHERE embedded=1'),
      );
      unlinkSync(join(dir, 'worker-ready'));
      unlinkSync(join(dir, 'worker-exited'));
      unlinkSync(join(dir, 'kill-worker'));
      run = launch(dir);
      await until(() => existsSync(join(dir, 'worker-ready')));
      await until(() => count(db, 'SELECT count(*) n FROM rag_chunks WHERE embedded=0') === 0, 120000);
      await run.stop();
      expect(count(db, 'SELECT count(*) n FROM rag_chunks')).toBe(chunks);
      expect(count(db, 'SELECT count(*) n FROM rag_vec')).toBe(chunks);
    } finally {
      if (run && !existsSync(join(dir, 'worker-exited'))) await run.stop().catch(() => {});
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  200000,
);
