/** Test-only real utilityProcess barrier around a production Apple Notes source commit. */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAppleNotesSource } from '../appleNotesSourceDriver';

const [dir, optionsJson, barrier] = JSON.parse(process.env.BRIEF_CRASH_ARGS ?? '[]') as [string, string, string];
const db = new Database(join(dir, 'brief.db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise<void>(() => {});
};
const timer = setInterval(() => {}, 1000);
try {
  await runAppleNotesSource(db, {
    ...(JSON.parse(optionsJson) as { path: string; activate: boolean; controlGeneration: number }),
    signal: new AbortController().signal,
    beforeAccept: async (e) => {
      if (barrier === 'before-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    afterAccept: async (e) => {
      if (barrier === 'after-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
  });
} finally {
  clearInterval(timer);
  db.close();
}
