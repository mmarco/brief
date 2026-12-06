/** Test-only crash barrier around the production search projector (src/db/rag/indexer.ts). */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enumerateRagAccounts, ragProjector, RAG_RECIPE, RAG_TARGET } from '../../db/rag/indexer';
import { ensureProjectionTarget } from '../../db/source/sourceProjection';
import { RETRIEVAL_REPOSITORIES } from '../../db/source/sourceRetrieval';
import { replaySourceProjection } from '../../db/source/sourceProjector';
const [dir, , barrier] = JSON.parse(process.env.BRIEF_CRASH_ARGS!) as [string, string, string];
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
ensureProjectionTarget(db, RAG_TARGET, RAG_RECIPE);
enumerateRagAccounts(db);
const projector = ragProjector();
const block = async () => {
  writeFileSync(join(dir, 'barrier'), 'ready');
  await new Promise(() => undefined);
};
const keepAlive = setInterval(() => {}, 1000);
await replaySourceProjection(
  db,
  RETRIEVAL_REPOSITORIES,
  {
    ...projector,
    async compute(value, work) {
      const result = await projector.compute(value, work);
      if (barrier === 'before-publication') await block();
      return result;
    },
  },
  { budget: 1, maxAttempts: 5, delayMs: 1, maxDelayMs: 10, now: Date.now },
);
if (barrier === 'after-ack') await block();
clearInterval(keepAlive);
db.close();
