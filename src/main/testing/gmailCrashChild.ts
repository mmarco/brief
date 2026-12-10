/** Test-only OS process: the production driver, repository and file publisher. */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGmailSource } from '../gmailSourceDriver';
import { GmailHistoryExpiredError } from '../../connectors/gmail/errors';
import type { GmailSourceClient } from '../../connectors/gmail/source-client';
import { createGmailFixture, defaultFixtureMessages } from '../../connectors/gmail/test-fixtures';
const [dir, accountJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
// The benchmark reads 125 messages on five list pages; the crash runs read the default six, two per page.
const template = defaultFixtureMessages()[0]!;
const fixture = createGmailFixture(
  barrier === 'benchmark'
    ? {
        pageSize: 25,
        messages: Array.from({ length: 125 }, (_, i) => ({
          ...template,
          id: `bench-${String(i).padStart(4, '0')}`,
          internalDate: Date.now() - i * 60_000,
        })),
      }
    : { pageSize: 2 },
);
const base = fixture.client();
let expired = false;
const client: GmailSourceClient = {
  ...base,
  // during-recovery: the first history read finds the anchor too old, so the run walks the mailbox again.
  sourceHistory: async (...args) => {
    if (barrier === 'during-recovery' && !expired) {
      expired = true;
      throw new GmailHistoryExpiredError();
    }
    return base.sourceHistory(...args);
  },
};
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => {});
};
// Keep process alive at an async publication barrier until the parent kills it.
const timer = setInterval(() => {}, 1000);
try {
  const start = performance.now();
  await runGmailSource(db, client, JSON.parse(accountJson), {
    workDomains: [],
    signal: new AbortController().signal,
    filesRoot: join(dir, 'files'),
    beforeAccept: async (e) => {
      if (barrier === 'before-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    afterAccept: async (e) => {
      if (barrier === 'after-commit' && e.type === 'batch' && e.mutations.length) await block();
      if (
        barrier === 'during-recovery' &&
        e.checkpoint &&
        typeof e.checkpoint === 'object' &&
        !Array.isArray(e.checkpoint) &&
        e.checkpoint.phase === 'verify'
      )
        await block();
    },
    fileHooks: {
      afterWrite: async () => {
        if (barrier === 'after-write') await block();
      },
      afterRename: async () => {
        if (barrier === 'after-rename') await block();
      },
    },
  });
  if (barrier === 'benchmark') {
    writeFileSync(
      join(dir, 'metrics.json'),
      JSON.stringify({
        elapsedMs: Math.round(performance.now() - start),
        workerPeakRssKiB: process.resourceUsage().maxRSS,
      }),
    );
    await block();
  }
} finally {
  clearInterval(timer);
  db.close();
}
