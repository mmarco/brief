/**
 * Test-only OS process for the Slack crash tests: the production driver,
 * repository and download publisher over the in-process slacrawl fixture.
 * Runs under node or as a real Electron utilityProcess (gmailCrashElectron.ts).
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSlackSpec, type SlackSourceSpec } from '../slackSourceDriver';
import { fakeSlacrawl } from '../../connectors/slack/test-fixtures';
const [dir, specJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const NOW = Date.UTC(2026, 8, 20);
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const spec = JSON.parse(specJson) as SlackSourceSpec;
const block = async (): Promise<void> => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => {});
};
const timer = setInterval(() => {}, 1000);
const options = {
  region: 'US',
  signal: new AbortController().signal,
  now: () => NOW,
  pageSize: 50,
  filesRoot: join(dir, 'files'),
  // The pace's waits (D119) return at once: the clock is fixed here.
  sleep: async () => {},
  spawnFn: fakeSlacrawl({ SLACRAWL_STUB_NOW: String(NOW) }).spawnFn,
  beforeAccept: async (e: { type: string; mutations?: unknown[] }) => {
    if (barrier === 'before-commit' && e.type === 'batch' && e.mutations?.length) await block();
  },
  afterAccept: async (e: { type: string; mutations?: unknown[] }) => {
    if (barrier === 'after-commit' && e.type === 'batch' && e.mutations?.length) await block();
  },
  fileHooks: {
    afterWrite: async () => {
      if (barrier === 'after-write') await block();
    },
    afterRename: async () => {
      if (barrier === 'after-rename') await block();
    },
  },
};
try {
  await runSlackSpec(db as never, { ...spec, step: 'check', maxConversations: 10 }, options as never);
  await runSlackSpec(db as never, { ...spec, step: 'files' }, options as never);
} finally {
  clearInterval(timer);
  db.close();
}
