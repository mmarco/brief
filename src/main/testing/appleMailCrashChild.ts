/** Test-only process exercising the production source and file publication seams. */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAppleMailSource } from '../appleMailSourceDriver';
const [dir, optionsJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const db = new Database(join(dir, 'brief.db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => {});
};
const timer = setInterval(() => {}, 1000);
try {
  await runAppleMailSource(db, {
    ...JSON.parse(optionsJson),
    signal: new AbortController().signal,
    now: () => 100001000,
    beforeAccept: async (e) => {
      if (barrier === 'before-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    afterAccept: async (e) => {
      if (barrier === 'after-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    fileHooks: {
      onDownloaded: async () => {
        if (barrier === 'after-file-commit') await block();
      },
      afterWrite: async () => {
        if (barrier === 'after-write') await block();
      },
      afterRename: async () => {
        if (barrier === 'after-rename') await block();
      },
    },
  });
} finally {
  clearInterval(timer);
  db.close();
}
