/** Test-only real utilityProcess barrier around Apple Contacts source publication. */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContactsFixture } from '../../connectors/apple-contacts/test-fixtures';
import { runAppleContactsSource } from '../appleContactsSourceDriver';

const [dir, accountJson, barrier] = JSON.parse(process.env.BRIEF_CRASH_ARGS ?? '[]') as [string, string, string];
const db = new Database(join(dir, 'brief.db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise<void>(() => {});
};
const timer = setInterval(() => {}, 1000);
try {
  await runAppleContactsSource(db, {
    ...(JSON.parse(accountJson) as { accountId: string; generation: number; fixture: boolean }),
    native: createContactsFixture(),
    phoneRegion: 'US',
    signal: new AbortController().signal,
    beforeAccept: async (e) => {
      if (barrier === 'before-commit' && e.type === 'snapshot-complete') await block();
    },
    afterAccept: async (e) => {
      if (barrier === 'after-commit' && e.type === 'snapshot-complete') await block();
    },
  });
} finally {
  clearInterval(timer);
  db.close();
}
