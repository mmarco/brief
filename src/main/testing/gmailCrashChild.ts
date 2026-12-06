/** Test-only OS process: the production driver, repository and file publisher. */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runGmailSource } from '../gmailSourceDriver';
import { GogGmailClient } from '../../connectors/gmail/gog-client';
import { createGmailFixture, fixtureTokens } from '../../connectors/gmail/test-fixtures';
import { gogFixtureSpawn } from '../../../tests/fixtures/helper-spawn';
const [dir, accountJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const fixture = createGmailFixture({ pageSize: 2 });
let expired = false;
const client = new GogGmailClient({
  binaryPath: barrier === 'benchmark' ? resolve('seeds/gog-fixture/gog-stub.sh') : '/unused',
  gogHome: dir,
  credentials: { clientId: 'c', clientSecret: 's' },
  tokens: fixtureTokens(),
  ...(barrier === 'benchmark'
    ? process.platform === 'win32'
      ? { spawnFn: gogFixtureSpawn }
      : {}
    : {
        spawnFn: async (args: readonly string[], env: NodeJS.ProcessEnv, signal?: AbortSignal) => {
          if (barrier === 'during-recovery' && args.includes('users.history.list') && !expired) {
            expired = true;
            return { code: 5, stdout: '', stderr: 'missing' };
          }
          return fixture.spawnFn(args, env, signal);
        },
      }),
});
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
