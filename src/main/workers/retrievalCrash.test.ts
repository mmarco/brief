import { it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import electronPath from 'electron';
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { open } from '../../db/index';
import { ensureSourceAccount } from '../../db/source/sourceAccounts';
import { putSourceRecord, type SourceRecord } from '../../db/source/sourceRecords';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { normalizeContent } from '../../shared/node/contentNormalization';
import { stepRagIndex } from '../../db/rag/indexer';
let bundle: string;
beforeAll(async () => {
  mkdirSync('node_modules/.cache', { recursive: true });
  bundle = mkdtempSync(resolve('node_modules/.cache/retrieval-crash-'));
  await build({
    entryPoints: {
      child: resolve('src/main/testing/retrievalCrashChild.ts'),
      parent: resolve('src/main/testing/gmailCrashElectron.ts'),
    },
    outdir: bundle,
    outExtension: { '.js': '.mjs' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
  });
});
afterAll(() => rmSync(bundle, { recursive: true, force: true }));
for (const barrier of ['before-publication', 'after-ack'])
  it(`replays after actual utility SIGKILL ${barrier}`, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rag-crash-')),
      db = open(join(dir, 'db'));
    const account = ensureSourceAccount(db, 'gmail', 'test');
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
    const payload = fixturePayload('x', 'gmail');
    db.transaction(() => {
      putSourceRecord(db, record);
      RETRIEVAL_REPOSITORIES.gmail.write(db, record, { payload, normalized: normalizeContent(payload) });
    })();
    const child = spawn(
      electronPath as unknown as string,
      [
        join(bundle, 'parent.mjs'),
        dir,
        '{}',
        barrier,
        join(bundle, 'child.mjs'),
        `--user-data-dir=${join(dir, 'electron')}`,
      ],
      { stdio: 'ignore' },
    );
    const closed = new Promise<void>((r) => child.on('close', () => r()));
    try {
      const deadline = Date.now() + 15000;
      while (!existsSync(join(dir, 'worker-exited')) && child.exitCode === null && Date.now() < deadline)
        await new Promise((r) => setTimeout(r, 20));
      expect(existsSync(join(dir, 'worker-exited'))).toBe(true);
      await closed;
      expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({
        n: barrier === 'before-publication' ? 0 : 1,
      });
      for (let i = 0; i < 3; i++) await stepRagIndex(db);
      // The whole chunk set or none: exactly one document, its chunks in FTS once.
      expect(db.prepare('SELECT count(*) n FROM rag_documents').get()).toEqual({ n: 1 });
      expect(db.prepare("SELECT count(*) n FROM source_projection_work WHERE target_id='rag'").get()).toEqual({ n: 0 });
      expect(db.prepare("SELECT count(*) n FROM rag_fts WHERE rag_fts MATCH 'hello*'").get()).toEqual({ n: 1 });
    } finally {
      if (child.exitCode === null) child.kill('SIGKILL');
      await closed;
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
